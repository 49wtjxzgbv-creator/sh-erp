import { Injectable, Logger } from '@nestjs/common';
import { IncomingDocumentStatus, Prisma } from '@prisma/client';
import { PrismaService } from '../../../prisma/prisma.service';
import { RequestUser } from '../../../common/decorators/current-user.decorator';
import { CodedNotFoundException } from '../../../common/api-exceptions';
import { FilesService } from '../../files/files.service';
import { SendIncomingDocumentDto, UpdateIncomingDocumentDto } from './dto/incoming-document.dto';

/**
 * Накладні та інвойси, надіслані комірнику (2026-12-13 — "щоб
 * адміністратор міг надсилати комірнику накладні і інвойси щоб він міг
 * мати їх в системі а не тільки завантажувати ... з свого компютера").
 *
 * The act is SENDING, not filing — the user said so explicitly when the
 * first cut read like an upload form: "логіка не саме в систему
 * адміністратор надсилає накладну/інвойс у систему, а саме надсилає
 * комірнику". So the row lands in the warehouse's own list, counts as
 * new until somebody acts on it, and carries who sent it.
 *
 * The file lives in FileAsset (entityType 'IncomingDocument', domain
 * INCOMING_DOCUMENT), attached after this row exists — an upload needs
 * an entity to hang on, same order as every other document field here.
 */
@Injectable()
export class IncomingDocumentsService {
  private readonly logger = new Logger(IncomingDocumentsService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly filesService: FilesService,
  ) {}

  async send(user: RequestUser, dto: SendIncomingDocumentDto) {
    /*
     * Typed as the payload MINUS companyId, then cast once on the way in:
     * the tenant extension stamps companyId on the top-level payload at
     * runtime, so the generated input type asks for a field we must not
     * pass. Spelling the type out (instead of `as any` on the literal)
     * keeps every other field checked — a заявка shipped broken earlier
     * this session precisely because a blanket cast hid a bad payload.
     */
    const data: Omit<Prisma.IncomingDocumentUncheckedCreateInput, 'companyId'> = {
      title: dto.title.trim(),
      kind: dto.kind ?? 'DELIVERY_NOTE',
      supplierId: dto.supplierId ?? null,
      note: dto.note?.trim() || null,
      sentById: user.userId,
    };
    const document = await this.prisma.tenant.incomingDocument.create({
      data: data as Prisma.IncomingDocumentUncheckedCreateInput,
    });
    this.logger.log(`Incoming document "${document.title}" sent to the warehouse.`);
    return this.findOne(user, document.id);
  }

  async list(user: RequestUser, filters: { status?: string } = {}) {
    const documents = await this.prisma.tenant.incomingDocument.findMany({
      where: { ...(filters.status ? { status: filters.status as IncomingDocumentStatus } : {}) },
      orderBy: { createdAt: 'desc' },
      include: {
        supplier: { select: { id: true, name: true } },
        sentBy: { select: { id: true, fullName: true } },
        processedBy: { select: { id: true, fullName: true } },
      },
    });

    // One batch call for every document's attachment, not one per row.
    const filesByDocument = await this.filesService.listForEntities(
      user,
      'IncomingDocument',
      documents.map((d) => d.id),
      ['INCOMING_DOCUMENT'],
    );

    return documents.map((document) => ({
      ...this.shape(document),
      files: (filesByDocument[document.id] ?? []).map((file: { id: string; originalName: string; downloadUrl: string }) => ({
        id: file.id,
        originalName: file.originalName,
        downloadUrl: file.downloadUrl,
      })),
    }));
  }

  /** How many the warehouse has not acted on — the badge in their menu. */
  async newCount(user: RequestUser): Promise<{ count: number }> {
    const count = await this.prisma.tenant.incomingDocument.count({ where: { status: 'NEW' } });
    return { count };
  }

  async findOne(user: RequestUser, id: string) {
    const document = await this.prisma.tenant.incomingDocument.findUnique({
      where: { id },
      include: {
        supplier: { select: { id: true, name: true } },
        sentBy: { select: { id: true, fullName: true } },
        processedBy: { select: { id: true, fullName: true } },
      },
    });
    if (!document) throw new CodedNotFoundException('INCOMING_DOCUMENT_NOT_FOUND', 'Document not found.');

    // listForEntities, not listForEntity: only the batch variant attaches
    // the presigned downloadUrl, and the screen needs a link to click.
    const byDocument = await this.filesService.listForEntities(user, 'IncomingDocument', [id], ['INCOMING_DOCUMENT']);
    return {
      ...this.shape(document),
      files: (byDocument[id] ?? []).map((file: { id: string; originalName: string; downloadUrl: string }) => ({
        id: file.id,
        originalName: file.originalName,
        downloadUrl: file.downloadUrl,
      })),
    };
  }

  async update(user: RequestUser, id: string, dto: UpdateIncomingDocumentDto) {
    await this.requireExisting(id);
    await this.prisma.tenant.incomingDocument.update({
      where: { id },
      data: {
        ...(dto.title !== undefined ? { title: dto.title.trim() } : {}),
        ...(dto.kind !== undefined ? { kind: dto.kind } : {}),
        ...(dto.supplierId !== undefined ? { supplierId: dto.supplierId || null } : {}),
        ...(dto.note !== undefined ? { note: dto.note?.trim() || null } : {}),
      },
    });
    return this.findOne(user, id);
  }

  /**
   * "Опрацьовано" — the storekeeper has received against it, or decided
   * nothing is owed. Stamped with who, so a question days later has an
   * answer. Re-marking is allowed and simply moves the stamp; un-marking
   * puts it back in the new pile.
   */
  async setProcessed(user: RequestUser, id: string, processed: boolean) {
    await this.requireExisting(id);
    await this.prisma.tenant.incomingDocument.update({
      where: { id },
      data: processed
        ? { status: 'PROCESSED', processedById: user.userId, processedAt: new Date() }
        : { status: 'NEW', processedById: null, processedAt: null },
    });
    return this.findOne(user, id);
  }

  /** Withdrawing a document somebody sent by mistake. The file goes with it. */
  async remove(user: RequestUser, id: string) {
    await this.requireExisting(id);
    const files = await this.filesService.listForEntity(user, 'IncomingDocument', id, ['INCOMING_DOCUMENT']);
    for (const file of files) {
      await this.filesService.delete(user, file.id);
    }

    await this.prisma.tenant.incomingDocument.delete({ where: { id } });
    return { deleted: true };
  }

  private async requireExisting(id: string) {
    const existing = await this.prisma.tenant.incomingDocument.findUnique({ where: { id } });
    if (!existing) throw new CodedNotFoundException('INCOMING_DOCUMENT_NOT_FOUND', 'Document not found.');
    return existing;
  }

  private shape(document: Record<string, any>) {
    return {
      id: document.id as string,
      title: document.title as string,
      kind: document.kind as string,
      status: document.status as string,
      note: (document.note as string | null) ?? null,
      supplier: document.supplier ?? null,
      sentBy: document.sentBy ?? null,
      sentAt: document.sentAt as Date,
      processedBy: document.processedBy ?? null,
      processedAt: (document.processedAt as Date | null) ?? null,
      createdAt: document.createdAt as Date,
    };
  }
}
