import { IncomingDocumentsService } from './incoming-documents.service';

/**
 * Mocked-Prisma tests, same convention as the rest of this module. They
 * cannot prove the payload is valid Prisma input — that is what the
 * isolated-Postgres run does — so the one thing they DO pin is the shape
 * we got wrong before: no `companyId` in the payload (the tenant
 * extension stamps it), and a composite-relation scalar passed flat.
 */
describe('IncomingDocumentsService', () => {
  let service: IncomingDocumentsService;
  let prisma: any;
  let files: any;
  const user = { userId: 'u1', companyId: 'c1', email: 'admin@b.com', roleId: 'r1' };

  const row = (overrides: Record<string, unknown> = {}) => ({
    id: 'doc1',
    title: 'ВН-1024',
    kind: 'DELIVERY_NOTE',
    status: 'NEW',
    note: null,
    supplier: { id: 's1', name: 'Метизбуд' },
    sentBy: { id: 'u1', fullName: 'Адмін' },
    sentAt: new Date('2026-12-13T10:00:00Z'),
    processedBy: null,
    processedAt: null,
    createdAt: new Date('2026-12-13T10:00:00Z'),
    ...overrides,
  });

  beforeEach(() => {
    jest.clearAllMocks();
    prisma = {
      tenant: {
        incomingDocument: {
          create: jest.fn().mockResolvedValue({ id: 'doc1', title: 'ВН-1024' }),
          findMany: jest.fn().mockResolvedValue([row()]),
          findUnique: jest.fn().mockResolvedValue(row()),
          update: jest.fn().mockResolvedValue(row()),
          delete: jest.fn().mockResolvedValue(row()),
          count: jest.fn().mockResolvedValue(3),
        },
      },
    };
    files = {
      listForEntities: jest.fn().mockResolvedValue({
        doc1: [{ id: 'f1', originalName: 'vn-1024.pdf', downloadUrl: 'https://r2/vn-1024.pdf' }],
      }),
      listForEntity: jest.fn().mockResolvedValue([{ id: 'f1' }]),
      delete: jest.fn().mockResolvedValue({ deleted: true }),
    };
    service = new IncomingDocumentsService(prisma, files);
  });

  describe('send', () => {
    it('writes no companyId and keeps supplierId flat (composite relation, stamped by the tenant extension)', async () => {
      await service.send(user, { title: '  ВН-1024  ', kind: 'INVOICE', supplierId: 's1', note: '  без пакувального листа  ' });

      const { data } = prisma.tenant.incomingDocument.create.mock.calls[0][0];
      expect(data).toEqual({
        title: 'ВН-1024',
        kind: 'INVOICE',
        supplierId: 's1',
        note: 'без пакувального листа',
        sentById: 'u1',
      });
      expect(data).not.toHaveProperty('companyId');
      expect(data).not.toHaveProperty('supplier');
      expect(data).not.toHaveProperty('status');
    });

    it('defaults to a накладна and leaves the supplier unknown when it was not given', async () => {
      await service.send(user, { title: 'від Метизбуду, 13.12' });

      const { data } = prisma.tenant.incomingDocument.create.mock.calls[0][0];
      expect(data.kind).toBe('DELIVERY_NOTE');
      expect(data.supplierId).toBeNull();
      expect(data.note).toBeNull();
    });

    it('returns the document with its (still empty) file list', async () => {
      files.listForEntities.mockResolvedValue({});

      const result = await service.send(user, { title: 'ВН-1024' });

      expect(result).toMatchObject({ id: 'doc1', title: 'ВН-1024', status: 'NEW' });
      expect(result.files).toEqual([]);
    });
  });

  describe('list', () => {
    it('attaches every document’s files in one batch call, newest first', async () => {
      const result = await service.list(user);

      expect(prisma.tenant.incomingDocument.findMany).toHaveBeenCalledWith(
        expect.objectContaining({ orderBy: { createdAt: 'desc' } }),
      );
      expect(files.listForEntities).toHaveBeenCalledTimes(1);
      expect(files.listForEntities).toHaveBeenCalledWith(user, 'IncomingDocument', ['doc1'], ['INCOMING_DOCUMENT']);
      expect(result[0].files).toEqual([
        { id: 'f1', originalName: 'vn-1024.pdf', downloadUrl: 'https://r2/vn-1024.pdf' },
      ]);
    });

    it('filters by status when the screen asks for one, and not otherwise', async () => {
      await service.list(user, { status: 'PROCESSED' });
      expect(prisma.tenant.incomingDocument.findMany.mock.calls[0][0].where).toEqual({ status: 'PROCESSED' });

      await service.list(user);
      expect(prisma.tenant.incomingDocument.findMany.mock.calls[1][0].where).toEqual({});
    });
  });

  it('newCount counts only what the warehouse has not acted on', async () => {
    expect(await service.newCount(user)).toEqual({ count: 3 });
    expect(prisma.tenant.incomingDocument.count).toHaveBeenCalledWith({ where: { status: 'NEW' } });
  });

  describe('findOne', () => {
    it('throws a coded 404 so the screen can say «не знайдено» instead of a blank error', async () => {
      prisma.tenant.incomingDocument.findUnique.mockResolvedValue(null);
      await expect(service.findOne(user, 'nope')).rejects.toMatchObject({ response: expect.objectContaining({ code: 'INCOMING_DOCUMENT_NOT_FOUND' }) });
    });
  });

  describe('update', () => {
    it('touches only the fields that were sent', async () => {
      await service.update(user, 'doc1', { note: '  привезуть завтра  ' });

      expect(prisma.tenant.incomingDocument.update).toHaveBeenCalledWith({
        where: { id: 'doc1' },
        data: { note: 'привезуть завтра' },
      });
    });

    it('clears the supplier when it is sent back empty', async () => {
      await service.update(user, 'doc1', { supplierId: '' });
      expect(prisma.tenant.incomingDocument.update.mock.calls[0][0].data).toEqual({ supplierId: null });
    });

    it('refuses to update a document that is not there', async () => {
      prisma.tenant.incomingDocument.findUnique.mockResolvedValue(null);
      await expect(service.update(user, 'nope', { title: 'x' })).rejects.toMatchObject({
        response: expect.objectContaining({ code: 'INCOMING_DOCUMENT_NOT_FOUND' }),
      });
      expect(prisma.tenant.incomingDocument.update).not.toHaveBeenCalled();
    });
  });

  describe('setProcessed', () => {
    it('stamps who marked it and when', async () => {
      await service.setProcessed(user, 'doc1', true);

      const { data } = prisma.tenant.incomingDocument.update.mock.calls[0][0];
      expect(data.status).toBe('PROCESSED');
      expect(data.processedById).toBe('u1');
      expect(data.processedAt).toBeInstanceOf(Date);
    });

    it('un-marking puts it back in the new pile and wipes the stamp', async () => {
      await service.setProcessed(user, 'doc1', false);

      expect(prisma.tenant.incomingDocument.update.mock.calls[0][0].data).toEqual({
        status: 'NEW',
        processedById: null,
        processedAt: null,
      });
    });
  });

  describe('remove', () => {
    it('deletes the attached files before the row — FileAsset would otherwise outlive its entity', async () => {
      const order: string[] = [];
      files.delete.mockImplementation(async () => void order.push('file'));
      prisma.tenant.incomingDocument.delete.mockImplementation(async () => void order.push('row'));

      await service.remove(user, 'doc1');

      expect(order).toEqual(['file', 'row']);
      expect(files.delete).toHaveBeenCalledWith(user, 'f1');
    });
  });
});
