/**
 * Walks a BOM down to the products it is made of, with how many of each
 * go into ONE unit of the root assembly.
 *
 * Breadth-first: one query per level of the tree, not one per node, so a
 * deep assembly costs a handful of round trips rather than hundreds.
 * `visited` guards a BOM that (directly or through a chain) references
 * itself — without it such a model would spin until the transaction
 * timed out.
 *
 * Quantities multiply down the tree: a sub-assembly used twice, itself
 * holding four bolts, contributes eight bolts. `contribution` carries
 * that factor, which is why `multiplier` is keyed per assembly rather
 * than being a single number.
 *
 * Extracted 2026-12-15. `SourcingAppService#flattenAssemblyProductIds`
 * and `MorningAuditService#flattenAssembly` were byte-identical apart
 * from one local variable's name, and the latter's comment said plainly:
 * "Duplicated rather than imported because that method is private to a
 * service with a different job; if a third caller ever appears, that is
 * the moment to extract it rather than now." The assistant's shortage
 * tool is that third caller.
 *
 * `tx` is a tenant-scoped transaction client — this reads
 * `assemblyComponent` only, so RLS does the company filtering and this
 * function never has to think about it. Typed `any` for the same reason
 * `MorningAuditService` does: Prisma's generated `findMany` is generic
 * over `Exact<>` argument types that no hand-written structural type can
 * satisfy, and narrowing it here would only buy a cast at every call
 * site. The ROW shape below is still spelled out, which is where a
 * mistake would actually bite.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function flattenAssemblyProductQty(tx: any, rootAssemblyId: string): Promise<Map<string, number>> {
  const productQty = new Map<string, number>();
  const visited = new Set<string>([rootAssemblyId]);
  let multiplier = new Map<string, number>([[rootAssemblyId, 1]]);
  let frontier = [rootAssemblyId];

  while (frontier.length > 0) {
    const components: AssemblyComponentRow[] = await tx.assemblyComponent.findMany({ where: { assemblyId: { in: frontier } } });
    const next = new Map<string, number>();
    for (const line of components) {
      const contribution = (multiplier.get(line.assemblyId) ?? 0) * Number(line.qtyPerUnit);
      if (line.componentType === 'PRODUCT' && line.productId) {
        productQty.set(line.productId, (productQty.get(line.productId) ?? 0) + contribution);
      } else if (line.componentType === 'ASSEMBLY' && line.subAssemblyId && !visited.has(line.subAssemblyId)) {
        next.set(line.subAssemblyId, (next.get(line.subAssemblyId) ?? 0) + contribution);
      }
    }
    for (const id of next.keys()) visited.add(id);
    multiplier = next;
    frontier = [...next.keys()];
  }
  return productQty;
}

/** Only the columns the walk reads — deliberately not Prisma's generated type, so this stays usable from a plain test with a hand-built fake. */
interface AssemblyComponentRow {
  assemblyId: string;
  componentType: string;
  productId: string | null;
  subAssemblyId: string | null;
  qtyPerUnit: unknown;
}
