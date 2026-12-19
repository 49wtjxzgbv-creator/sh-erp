import { Injectable, Logger } from '@nestjs/common';
import { PDFParse } from 'pdf-parse';
import { CodedBadRequestException, CodedNotFoundException } from '../../common/api-exceptions';
import { RequestUser } from '../../common/decorators/current-user.decorator';
import { PrismaService } from '../../prisma/prisma.service';
import { renderHtmlToPdf } from '../../common/pdf/html-to-pdf';
import { FilesService } from '../files/files.service';
import { parseStuertzDocument } from '../sales/stuertz-invoice.parser';
import {
  canonicalClient,
  renderInvoiceReportHtml,
  reportWords,
  type InvoiceReportView,
  type ReportLanguage,
} from './invoice-report-renderer';
import type { CreateInvoiceReportDto, UpdateInvoiceReportDto } from './dto/invoice-report.dto';

/**
 * Invoice reports — "обирати замовлення для яких він потрібен і мати
 * можливість редагувати цей звіт" (2026-12-19).
 *
 * The extraction is the same one that was run from a script three times
 * by hand, and the edits are the same corrections that had to be passed
 * to it on the command line each time. The point of saving them is that
 * they are the expensive part: which line item splits one invoice
 * between two orders, what a photographed invoice says, which invoices
 * have no attachment at all. Re-running the extraction keeps every one
 * of them — see `refresh`.
 */
@Injectable()
export class InvoiceReportsService {
  private readonly logger = new Logger(InvoiceReportsService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly files: FilesService,
  ) {}

  /**
   * Bytes → text. Its own method so a test can hand the classifier a
   * document without first having to produce a byte-valid PDF — what is
   * worth testing here is which documents end up on the sheet, not
   * whether pdf-parse can read a PDF.
   */
  async readPdfText(bytes: Buffer): Promise<string> {
    return (await new PDFParse({ data: bytes }).getText()).text;
  }

  // The tenant extension scopes every query to the caller's company, so
  // `list` needs nothing off the user itself — the parameter stays for
  // the shape every other method here has.
  async list(_user: RequestUser) {
    const reports = await this.prisma.tenant.invoiceReport.findMany({
      orderBy: { updatedAt: 'desc' },
      include: {
        orders: { include: { customerOrder: { select: { orderNumber: true } } }, orderBy: { position: 'asc' } },
        lines: { where: { deletedAt: null }, select: { amount: true, excluded: true } },
      },
    });

    return reports.map((r) => ({
      id: r.id,
      name: r.name,
      language: r.language,
      updatedAt: r.updatedAt,
      orderNumbers: r.orders.map((o) => (o.customerOrder.orderNumber ?? '').trim() || '(без номера)'),
      invoiceCount: r.lines.filter((l) => !l.excluded).length,
      total: r.lines.filter((l) => !l.excluded).reduce((sum, l) => sum + Number(l.amount ?? 0), 0),
    }));
  }

  async get(user: RequestUser, id: string) {
    const report = await this.prisma.tenant.invoiceReport.findUnique({
      where: { id },
      include: {
        orders: {
          orderBy: { position: 'asc' },
          include: { customerOrder: { select: { id: true, orderNumber: true, clientName: true } } },
        },
        lines: { where: { deletedAt: null }, orderBy: [{ customerOrderId: 'asc' }, { invoiceNumber: 'asc' }] },
      },
    });
    if (!report) throw new CodedNotFoundException('INVOICE_REPORT_NOT_FOUND', 'Звіт не знайдено.');

    return {
      id: report.id,
      name: report.name,
      language: report.language,
      updatedAt: report.updatedAt,
      orders: report.orders.map((o) => ({
        customerOrderId: o.customerOrderId,
        orderNumber: (o.customerOrder.orderNumber ?? '').trim() || '(без номера)',
        client: canonicalClient(o.customerOrder.clientName),
        position: o.position,
        lines: report.lines
          .filter((l) => l.customerOrderId === o.customerOrderId)
          .map((l) => ({
            id: l.id,
            invoiceNumber: l.invoiceNumber,
            amount: l.amount === null ? null : Number(l.amount),
            currency: l.currency,
            documentDate: l.documentDate,
            note: l.note,
            source: l.source,
            alsoInPln: l.alsoInPln,
            fileAssetId: l.fileAssetId,
            unreadable: l.unreadable,
            excluded: l.excluded,
          })),
      })),
    };
  }

  async create(user: RequestUser, dto: CreateInvoiceReportDto) {
    if (dto.orderIds.length === 0) {
      throw new CodedBadRequestException('INVOICE_REPORT_NO_ORDERS', 'Оберіть хоча б одне замовлення.');
    }
    const extracted = await this.extract(user, dto.orderIds);

    const report = await this.prisma.tenant.invoiceReport.create({
      // `companyId` explicitly, same as every other service here: the
      // tenant extension stamps it anyway, but the generated types still
      // require it and passing it keeps the two in agreement.
      data: { companyId: user.companyId, name: dto.name, language: dto.language ?? 'uk', createdById: user.userId },
    });
    await this.writeOrders(user.companyId, report.id, dto.orderIds);
    for (const line of extracted) {
      await this.prisma.tenant.invoiceReportLine.create({
        data: { ...line, companyId: user.companyId, reportId: report.id },
      });
    }

    return this.get(user, report.id);
  }

  async update(user: RequestUser, id: string, dto: UpdateInvoiceReportDto) {
    await this.get(user, id); // 404s for another company's report before anything is written

    if (dto.name !== undefined || dto.language !== undefined) {
      await this.prisma.tenant.invoiceReport.update({
        where: { id },
        data: { name: dto.name, language: dto.language },
      });
    }
    if (dto.orderIds) {
      await this.prisma.tenant.invoiceReportOrder.deleteMany({ where: { reportId: id } });
      await this.writeOrders(user.companyId, id, dto.orderIds);
      // A line whose order was dropped from the report goes with it.
      await this.prisma.tenant.invoiceReportLine.deleteMany({
        where: { reportId: id, customerOrderId: { notIn: dto.orderIds } },
      });
    }
    for (const line of dto.lines ?? []) {
      if (line.delete) {
        /*
         * Soft. `refresh` keeps every line it has ever seen in its
         * "known" set, so a deleted invoice stays deleted instead of
         * reappearing off the same attachment on the next re-read.
         */
        await this.prisma.tenant.invoiceReportLine.update({
          where: { id: line.id },
          data: { deletedAt: new Date() },
        });
        continue;
      }
      await this.prisma.tenant.invoiceReportLine.update({
        where: { id: line.id },
        data: {
          invoiceNumber: line.invoiceNumber,
          amount: line.amount,
          currency: line.currency,
          documentDate: line.documentDate ? new Date(line.documentDate) : undefined,
          note: line.note,
          excluded: line.excluded,
          // Typing a figure in is what resolves an unreadable scan.
          unreadable: line.amount !== undefined && line.amount !== null ? false : undefined,
        },
      });
    }
    for (const line of dto.newLines ?? []) {
      await this.prisma.tenant.invoiceReportLine.create({
        data: {
          companyId: user.companyId,
          reportId: id,
          customerOrderId: line.customerOrderId,
          invoiceNumber: line.invoiceNumber,
          amount: line.amount,
          currency: line.currency ?? 'EUR',
          documentDate: line.documentDate ? new Date(line.documentDate) : null,
          note: line.note,
          source: 'MANUAL',
        },
      });
    }

    return this.get(user, id);
  }

  async remove(user: RequestUser, id: string) {
    await this.get(user, id);
    await this.prisma.tenant.invoiceReport.delete({ where: { id } });
    return { deleted: true };
  }

  /**
   * Re-reads the attachments and folds anything new in, WITHOUT touching
   * what a person has already decided.
   *
   * This is the whole reason the report is saved. A re-extraction that
   * overwrote the figures would wipe exactly the work that cannot be
   * automated: an invoice split between two orders at a line item, a
   * photographed invoice somebody read by eye, an invoice with no
   * attachment that was typed in from the order card.
   */
  async refresh(user: RequestUser, id: string) {
    // Deliberately NOT filtered by deletedAt: a line somebody removed is
    // still known, and knowing it is what stops the re-read from
    // resurrecting it.
    const existing = await this.prisma.tenant.invoiceReportLine.findMany({ where: { reportId: id } });
    const orders = await this.prisma.tenant.invoiceReportOrder.findMany({
      where: { reportId: id },
      orderBy: { position: 'asc' },
    });
    const known = new Set(existing.map((l) => `${l.customerOrderId}|${l.invoiceNumber}`));

    let added = 0;
    for (const line of await this.extract(user, orders.map((o) => o.customerOrderId))) {
      if (known.has(`${line.customerOrderId}|${line.invoiceNumber}`)) continue;
      await this.prisma.tenant.invoiceReportLine.create({ data: { ...line, companyId: user.companyId, reportId: id } });
      added++;
    }

    return { ...(await this.get(user, id)), added };
  }

  async renderPdf(user: RequestUser, id: string): Promise<{ pdf: Buffer; filename: string }> {
    const report = await this.get(user, id);
    const lang: ReportLanguage = report.language === 'de' ? 'de' : 'uk';

    const view: InvoiceReportView = {
      orders: report.orders.map((o) => {
        const invoices = o.lines
          .filter((l) => !l.excluded)
          .map((l) => ({
            number: l.invoiceNumber,
            amount: l.amount ?? 0,
            currency: l.currency,
            date: l.documentDate ? l.documentDate.toISOString() : null,
            // «Польща»/«Polen» is composed HERE, in the language the
            // sheet is being printed in — the line only records the fact.
            note: [l.alsoInPln ? reportWords(lang).poland : null, l.note].filter(Boolean).join(' · ') || null,
          }));
        return {
          orderNumber: o.orderNumber,
          client: o.client,
          invoices,
          total: invoices.reduce((sum, i) => sum + i.amount, 0),
        };
      }),
    };

    const pdf = await renderHtmlToPdf(renderInvoiceReportHtml(view, lang));
    const numbers = report.orders.map((o) => o.orderNumber).join('-');
    return { pdf, filename: `${lang === 'de' ? 'Stuertz-Rechnungen' : 'Інвойси-Stuertz'}-${numbers}.pdf` };
  }

  private async writeOrders(companyId: string, reportId: string, orderIds: string[]): Promise<void> {
    // Sequence is the sequence they were given in — "441639 поміняй це з
    // цим 440172 місцями" (2026-12-17) is a property of the report.
    for (const [position, customerOrderId] of orderIds.entries()) {
      await this.prisma.tenant.invoiceReportOrder.create({ data: { companyId, reportId, customerOrderId, position } });
    }
  }

  /**
   * Reads every PDF attached to these orders and returns the Stuertz
   * invoices among them, one row per invoice number per order.
   *
   * Deduplicated because the same PDF is routinely attached twice to one
   * order — once on its own and once through a finance record created
   * from it — and two rows would double its money in the total.
   */
  private async extract(user: RequestUser, orderIds: string[]) {
    const files = await this.prisma.tenant.fileAsset.findMany({
      where: {
        entityType: 'CustomerOrder',
        domain: 'CUSTOMER_ORDER_DOCUMENT',
        deletedAt: null,
        entityId: { in: orderIds },
        mimeType: { in: ['application/pdf', 'image/jpeg', 'image/png'] },
      },
      select: { id: true, entityId: true, originalName: true, mimeType: true },
      orderBy: { originalName: 'asc' },
    });

    const seen = new Map<string, { customerOrderId: string; invoiceNumber: string; amount: number | null; currency: string; documentDate: Date | null; alsoInPln: boolean; source: 'PARSED'; fileAssetId: string; unreadable: boolean }>();

    for (const file of files) {
      let text = '';
      if (file.mimeType === 'application/pdf') {
        try {
          const { bytes } = await this.files.getFileAssetBytes(user, file.id);
          text = await this.readPdfText(bytes);
        } catch (err) {
          // One unreadable attachment must not fail the whole report.
          this.logger.warn(`invoice report: could not read ${file.originalName}: ${(err as Error).message}`);
          continue;
        }
      }

      const doc = parseStuertzDocument(text);

      /*
       * Three outcomes, and getting the middle one wrong is how an
       * invoice disappears from a financial report.
       *
       *  - It reads as a Stuertz invoice → take it, with its amount.
       *  - There is nothing to read — a photo, or a PDF whose "text" is
       *    17 page markers and no words (500857 is exactly that) → list
       *    it with no amount and flag it. An invoice silently missing
       *    from the sheet is far worse than one that visibly needs a
       *    figure typed in.
       *  - It reads as something else — a delivery note, a Bestellung,
       *    an ARGIP proforma sitting in the same folder → skip it.
       */
      const unreadable = isUnreadable(text);
      if (!unreadable && (!doc.fromStuertz || doc.kind !== 'INVOICE')) continue;
      const invoiceNumber = doc.number ?? file.originalName.replace(/\.[^.]+$/, '');
      const key = `${file.entityId}|${invoiceNumber}`;
      if (seen.has(key)) continue;

      seen.set(key, {
        customerOrderId: file.entityId,
        invoiceNumber,
        amount: doc.amount,
        currency: doc.currency ?? 'EUR',
        documentDate: doc.date && !Number.isNaN(new Date(doc.date).getTime()) ? new Date(doc.date) : null,
        alsoInPln: doc.alsoInPln,
        source: 'PARSED',
        fileAssetId: file.id,
        unreadable,
      });
    }

    return [...seen.values()];
  }
}

/**
 * A document with no words in it — a photograph, or a PDF built from
 * scanned pages whose only extractable text is «-- 3 of 17 --» once per
 * sheet. Checking "the text is empty" is not enough; that was the first
 * version and it dropped 500857, a real 77 159,27 € invoice.
 */
function isUnreadable(text: string): boolean {
  const words = text
    .replace(/--\s*\d+\s*of\s*\d+\s*--/gi, '')
    .replace(/\s+/g, '');
  return words.length < 40;
}
