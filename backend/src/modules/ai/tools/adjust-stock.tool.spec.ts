import { AdjustProductStockTool } from './adjust-stock.tool';

/**
 * The one mutating AI tool, and the one that was reachable without the
 * permission that governs the same action everywhere else (2026-12-12).
 * `POST /ai/confirm-action` asks only for `ai:use-critical-actions`, so
 * this tool's own check IS the gate on `stock:adjust`.
 */
describe('AdjustProductStockTool', () => {
  let prisma: any;
  let stockService: any;
  let tool: AdjustProductStockTool;

  const product = { id: 'p1', article: '0013', name: 'Шуруповерт', qty: 10 };

  function context(permissions: string[]) {
    return { user: { id: 'u1', companyId: 'c1' }, permissions: new Set(permissions) } as any;
  }

  beforeEach(() => {
    prisma = { tenant: { product: { findFirst: jest.fn().mockResolvedValue(product) } } };
    stockService = { applyMovement: jest.fn().mockResolvedValue({ id: 'm1' }) };
    tool = new AdjustProductStockTool(prisma, stockService);
  });

  it('refuses to move stock for a user who may confirm AI actions but has no stock:adjust', async () => {
    const result = await tool.execute({ article: '0013', newQty: 4, reason: 'бій' }, context(['ai:use', 'ai:use-critical-actions']));

    expect(result).toMatchObject({ error: expect.stringContaining('stock:adjust') });
    expect(stockService.applyMovement).not.toHaveBeenCalled();
  });

  it('posts the movement when the user does hold stock:adjust', async () => {
    await tool.execute({ article: '0013', newQty: 4, reason: 'бій' }, context(['ai:use-critical-actions', 'stock:adjust']));

    expect(stockService.applyMovement).toHaveBeenCalledTimes(1);
    // Absolute target in, atomic delta out — 10 on the shelf, 4 wanted.
    expect(stockService.applyMovement.mock.calls[0][1]).toMatchObject({ type: 'ADJUST', qtyDelta: -6 });
  });

  /** The permission is checked BEFORE the catalogue lookup: a refusal must not leak whether an article exists. */
  it('refuses without even looking the article up', async () => {
    await tool.execute({ article: '0013', newQty: 4, reason: 'бій' }, context([]));

    expect(prisma.tenant.product.findFirst).not.toHaveBeenCalled();
  });
});
