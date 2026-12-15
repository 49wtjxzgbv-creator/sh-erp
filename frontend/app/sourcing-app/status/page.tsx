'use client';

import { StatusOverviewPanel } from '../status-overview-panel';

/**
 * Kept as a route after «Статус» left the tab bar (2026-12-15) so an open
 * phone or a shared link does not 404 — it simply renders what now lives
 * inside Постачальники. Nothing links here any more.
 */
export default function StatusPage() {
  return <StatusOverviewPanel />;
}
