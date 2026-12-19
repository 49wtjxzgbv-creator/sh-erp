import { InvoiceReportsService } from './invoice-reports.service';

/*
 * The parsing itself is covered by `stuertz-invoice.parser.spec.ts`. What
 * this file is about is the three decisions AROUND it that each quietly
 * produce a wrong number on a financial sheet:
 *
 *  - the same PDF attached twice to one order must be one line, not two;
 *  - a document with no text layer must still be LISTED, flagged, rather
 *    than silently dropped (500857 is a real 77 159,27 € invoice that a
 *    naive "no text, skip it" rule would have erased);
 *  - re-reading the attachments must not touch what a person decided.
 */
const user = { userId: 'u1', companyId: 'c1', email: 'a@b.com', roleId: 'r1' } as any;

const INVOICE_PDF = `
INVOICE
500858
Date: Jul 27, 2026
STÜRTZ POLSKA SPÓŁKA Z OGRANICZONĄ ODPOWIEDZIALNOŚCIĄ
750.42\tInvoice Amount EUR
3,227.78\tInvoice Amount PLN
`;
const DELIVERY_NOTE_PDF = `
DELIVERY NOTE
247342
Stuertz GmbH, Linzer Str. 24, 53577 Neustadt/Wied-Rott
Item Part No. Delivery Qty Unit
`;
/** All a 17-page scan yields: one page marker per sheet and not a single word. */
const SCAN_PDF = Array.from({ length: 17 }, (_, i) => `-- ${i + 1} of 17 --`).join('\n');

describe('InvoiceReportsService', () => {
  let service: InvoiceReportsService;
  let prisma: any;
  let files: any;
  let created: any[];

  function attach(list: Array<{ id: string; entityId: string; originalName: string; mimeType?: string; text: string }>) {
    prisma.tenant.fileAsset.findMany.mockResolvedValue(
      list.map((f) => ({ id: f.id, entityId: f.entityId, originalName: f.originalName, mimeType: f.mimeType ?? 'application/pdf' })),
    );
    // `getFileAssetBytes` hands back bytes; the service parses them. The
    // double returns a PDF whose text is whatever the case declared.
    files.getFileAssetBytes.mockImplementation(async (_u: unknown, id: string) => ({
      bytes: Buffer.from(list.find((f) => f.id === id)!.text, 'utf8'),
      mimeType: 'application/pdf',
      originalName: '',
    }));
  }

  beforeEach(() => {
    created = [];
    prisma = {
      tenant: {
        fileAsset: { findMany: jest.fn().mockResolvedValue([]) },
        invoiceReport: {
          create: jest.fn().mockResolvedValue({ id: 'rep1' }),
          findUnique: jest.fn().mockResolvedValue({ id: 'rep1', name: 'Звіт', language: 'uk', updatedAt: new Date(), orders: [], lines: [] }),
          update: jest.fn(),
          delete: jest.fn(),
          findMany: jest.fn().mockResolvedValue([]),
        },
        invoiceReportOrder: { create: jest.fn(), deleteMany: jest.fn(), findMany: jest.fn().mockResolvedValue([]) },
        invoiceReportLine: {
          create: jest.fn((args: any) => {
            created.push(args.data);
            return Promise.resolve(args.data);
          }),
          update: jest.fn(),
          delete: jest.fn(),
          deleteMany: jest.fn(),
          findMany: jest.fn().mockResolvedValue([]),
        },
      },
    };
    files = { getFileAssetBytes: jest.fn() };
    service = new InvoiceReportsService(prisma, files);
    // The seam: the case declares the document's TEXT, and the classifier
    // is what is under test. `getFileAssetBytes` still has to be called
    // for a PDF, which is itself asserted below for the photo case.
    service.readPdfText = async (bytes: Buffer) => bytes.toString('utf8');
  });

  it('extracts a Stuertz invoice with its EUR total and marks it as the Polish entity', async () => {
    attach([{ id: 'f1', entityId: 'o1', originalName: '500858.pdf', text: INVOICE_PDF }]);

    await service.create(user, { name: 'Звіт', orderIds: ['o1'] });

    expect(created).toHaveLength(1);
    expect(created[0]).toMatchObject({
      customerOrderId: 'o1',
      invoiceNumber: '500858',
      amount: 750.42,
      currency: 'EUR',
      alsoInPln: true,
      unreadable: false,
    });
  });

  it('writes one line when the same invoice is attached twice to one order', async () => {
    attach([
      { id: 'f1', entityId: 'o1', originalName: '500858.pdf', text: INVOICE_PDF },
      { id: 'f2', entityId: 'o1', originalName: '500858 (1).pdf', text: INVOICE_PDF },
    ]);

    await service.create(user, { name: 'Звіт', orderIds: ['o1'] });

    expect(created).toHaveLength(1);
  });

  it('keeps the same invoice on both orders it is attached to', async () => {
    // 500857 covers two orders and is split between them by hand; it has
    // to exist under each before anyone can split it.
    attach([
      { id: 'f1', entityId: 'o1', originalName: '500858.pdf', text: INVOICE_PDF },
      { id: 'f2', entityId: 'o2', originalName: '500858.pdf', text: INVOICE_PDF },
    ]);

    await service.create(user, { name: 'Звіт', orderIds: ['o1', 'o2'] });

    expect(created.map((l) => l.customerOrderId).sort()).toEqual(['o1', 'o2']);
  });

  it('lists a scan with no amount and flags it rather than dropping it', async () => {
    attach([{ id: 'f1', entityId: 'o1', originalName: '500857.pdf', text: SCAN_PDF }]);

    await service.create(user, { name: 'Звіт', orderIds: ['o1'] });

    expect(created).toHaveLength(1);
    expect(created[0]).toMatchObject({ invoiceNumber: '500857', amount: null, unreadable: true });
  });

  it('lists a photographed invoice too, and never tries to parse it', async () => {
    attach([{ id: 'f1', entityId: 'o1', originalName: 'WhatsApp Image.jpeg', mimeType: 'image/jpeg', text: '' }]);

    await service.create(user, { name: 'Звіт', orderIds: ['o1'] });

    expect(created[0]).toMatchObject({ unreadable: true, amount: null });
    expect(files.getFileAssetBytes).not.toHaveBeenCalled();
  });

  it('leaves out a delivery note', async () => {
    attach([{ id: 'f1', entityId: 'o1', originalName: 'LS 247342.pdf', text: DELIVERY_NOTE_PDF }]);

    await service.create(user, { name: 'Звіт', orderIds: ['o1'] });

    expect(created).toHaveLength(0);
  });

  it('leaves out an invoice from somebody other than Stuertz', async () => {
    attach([{ id: 'f1', entityId: 'o1', originalName: 'PRO_ARGIP.pdf', text: 'Proforma invoice No. 109695/OD/2026\nArgip Sp. z o. o.\n52,85 EUR\n' }]);

    await service.create(user, { name: 'Звіт', orderIds: ['o1'] });

    expect(created).toHaveLength(0);
  });

  it('refuses a report with no orders', async () => {
    await expect(service.create(user, { name: 'Звіт', orderIds: [] })).rejects.toThrow(/хоча б одне/);
  });

  describe('deleting a line', () => {
    it('marks it deleted rather than removing the row', async () => {
      await service.update(user, 'rep1', { lines: [{ id: 'l1', delete: true }] });

      expect(prisma.tenant.invoiceReportLine.delete).not.toHaveBeenCalled();
      expect(prisma.tenant.invoiceReportLine.update).toHaveBeenCalledWith(
        expect.objectContaining({ where: { id: 'l1' }, data: { deletedAt: expect.any(Date) } }),
      );
    });

    /*
     * The reason the delete is soft. A hard one would work exactly once:
     * the attachment is still on the order, so the next re-read would
     * find the invoice again and walk it straight back in.
     */
    it('stays deleted when the documents are re-read', async () => {
      prisma.tenant.invoiceReportOrder.findMany.mockResolvedValue([{ customerOrderId: 'o1', position: 0 }]);
      prisma.tenant.invoiceReportLine.findMany.mockResolvedValue([
        { customerOrderId: 'o1', invoiceNumber: '500858', deletedAt: new Date() },
      ]);
      attach([{ id: 'f1', entityId: 'o1', originalName: '500858.pdf', text: INVOICE_PDF }]);

      const result = await service.refresh(user, 'rep1');

      expect(result.added).toBe(0);
      expect(created).toHaveLength(0);
    });
  });

  describe('refresh', () => {
    it('adds an invoice that was attached since, and touches nothing that exists', async () => {
      prisma.tenant.invoiceReportOrder.findMany.mockResolvedValue([{ customerOrderId: 'o1', position: 0 }]);
      // Already on the report, with a figure somebody typed in by hand.
      prisma.tenant.invoiceReportLine.findMany.mockResolvedValue([
        { customerOrderId: 'o1', invoiceNumber: '500857', amount: 47504.68, source: 'MANUAL' },
      ]);
      attach([
        { id: 'f1', entityId: 'o1', originalName: '500857.pdf', text: SCAN_PDF },
        { id: 'f2', entityId: 'o1', originalName: '500858.pdf', text: INVOICE_PDF },
      ]);

      const result = await service.refresh(user, 'rep1');

      expect(result.added).toBe(1);
      expect(created).toHaveLength(1);
      expect(created[0].invoiceNumber).toBe('500858');
      // The hand-entered 500857 was neither rewritten nor duplicated.
      expect(prisma.tenant.invoiceReportLine.update).not.toHaveBeenCalled();
    });
  });
});
