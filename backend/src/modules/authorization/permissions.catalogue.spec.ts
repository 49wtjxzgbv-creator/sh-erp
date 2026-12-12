import { PERMISSIONS_CATALOGUE, DEFAULT_ROLES } from './permissions.catalogue';

/**
 * Pre-production audit (2026-08-24), point 2: exact, automated answer to
 * "which default roles get finance:* after this ships" — not a guess.
 *
 * IMPORTANT caveat this test does NOT and CANNOT cover (documented, not
 * silently missing): `DEFAULT_ROLES` only seeds a NEW company's roles at
 * signup time (CompanyService.createCompany -> RolesService.seedDefaultRoles).
 * Existing companies' already-created Role rows are NOT retroactively
 * updated when this catalogue gains new keys — `prisma db seed` only
 * upserts the global `permissions` table (making the key exist/resolvable),
 * never touches any company's `RolePermission` rows. An existing company's
 * Admin can self-grant `finance:*` via the already-existing /admin/roles
 * UI once the key exists, or an explicit one-time backfill migration is
 * needed if automatic rollout to existing companies is wanted — see the
 * accompanying audit report.
 */
describe('finance permissions in the catalogue', () => {
  it('defines exactly finance:read / finance:manage / finance:delete, no more no less', () => {
    const financeKeys = PERMISSIONS_CATALOGUE.filter((p) => p.resource === 'finance').map((p) => p.key);
    expect(financeKeys.sort()).toEqual(['finance:delete', 'finance:manage', 'finance:read']);
  });

  it('every finance key has a non-empty description (surfaced in the Roles UI)', () => {
    const financeDefs = PERMISSIONS_CATALOGUE.filter((p) => p.resource === 'finance');
    for (const def of financeDefs) {
      expect(def.description.length).toBeGreaterThan(0);
    }
  });

  it('a NEW company\'s Admin role gets all 3 finance keys (DEFAULT_ROLES admin = every catalogue key)', () => {
    const admin = DEFAULT_ROLES.find((r) => r.name === 'Admin')!;
    expect(admin.permissions).toEqual(expect.arrayContaining(['finance:read', 'finance:manage', 'finance:delete']));
  });

  it('no OTHER default role gets any finance:* key (deliberately admin-only, same sensitivity class as reports:valuation)', () => {
    const nonAdminRoles = DEFAULT_ROLES.filter((r) => r.name !== 'Admin');
    for (const role of nonAdminRoles) {
      const financeGrants = role.permissions.filter((k) => k.startsWith('finance:'));
      expect(financeGrants).toEqual([]);
    }
  });

  it('there is no "Manager" role in this system at all (only Admin/Storekeeper/Production/Sales/Viewer)', () => {
    const names = DEFAULT_ROLES.map((r) => r.name);
    expect(names).toEqual(['Admin', 'Storekeeper', 'Production', 'Sales', 'Viewer']);
  });
});

/**
 * Receiving split out of `purchase-orders:manage` (2026-12-12). The point
 * of the split is that the person at the shelf can book a delivery in
 * WITHOUT being able to write or price the order — so the test that
 * matters is which roles end up on each side of that line.
 *
 * Why it was split: in this company's own data, 17 RECEIVE movements had
 * ever been posted against 656 manual ADJUST corrections. Stock was being
 * patched by hand because the proper path sat behind a permission the
 * storekeeper did not have.
 */
describe('purchase-orders:receive', () => {
  it('exists in the catalogue with its own resource/action pair', () => {
    const def = PERMISSIONS_CATALOGUE.find((p) => p.key === 'purchase-orders:receive');
    expect(def).toMatchObject({ resource: 'purchase-orders', action: 'receive' });
    expect(def!.description.length).toBeGreaterThan(0);
  });

  it('is granted to Storekeeper — the whole reason the split exists', () => {
    const storekeeper = DEFAULT_ROLES.find((r) => r.name === 'Storekeeper')!;
    expect(storekeeper.permissions).toContain('purchase-orders:receive');
  });

  it('does NOT give Storekeeper the right to write or delete orders', () => {
    const storekeeper = DEFAULT_ROLES.find((r) => r.name === 'Storekeeper')!;
    expect(storekeeper.permissions).not.toContain('purchase-orders:manage');
    expect(storekeeper.permissions).not.toContain('purchase-orders:delete');
    // Reading them stays, otherwise there is no order to receive against.
    expect(storekeeper.permissions).toContain('purchase-orders:read');
  });

  it('a NEW company\'s Admin still gets it (Admin = every catalogue key)', () => {
    const admin = DEFAULT_ROLES.find((r) => r.name === 'Admin')!;
    expect(admin.permissions).toContain('purchase-orders:receive');
  });

  /**
   * The sidebar is permission-driven (components/domain/shell/sidebar.tsx),
   * so a key a role does not need is a module it stares at forever. These
   * four were dropped on 2026-12-12 for exactly that reason — this test is
   * what stops them drifting back in.
   */
  it('does not carry keys that only put extra modules in the menu', () => {
    const storekeeper = DEFAULT_ROLES.find((r) => r.name === 'Storekeeper')!;
    for (const key of ['cutting:read', 'planner:read', 'products:write', 'files:write', 'ai:use', 'ai:use-critical-actions', 'reports:read', 'finished-goods:read', 'finished-goods:manage']) {
      expect(storekeeper.permissions).not.toContain(key);
    }
    // …while everything the job actually needs stays. `purchase-orders:read`
    // in particular: Закупівлі left the menu (gated on `:manage`), but
    // booking a delivery in still has to open the order.
    for (const key of ['products:read', 'stock:read', 'stock:adjust', 'files:read', 'purchase-orders:read', 'purchase-orders:receive']) {
      expect(storekeeper.permissions).toContain(key);
    }
  });

  it('no other default role can receive — Production and Sales never touch the shelf', () => {
    for (const role of DEFAULT_ROLES.filter((r) => !['Admin', 'Storekeeper'].includes(r.name))) {
      expect(role.permissions).not.toContain('purchase-orders:receive');
    }
  });
});
