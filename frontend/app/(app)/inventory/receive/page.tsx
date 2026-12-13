'use client';

import { useTranslations } from 'next-intl';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { ReceiveStockForm } from '@/components/domain/inventory/receive-stock-form';
import { useHasPermission } from '@/lib/hooks/use-roles';

/**
 * Оприбуткування вручну as its own screen (2026-12-13 — "зроби в комірника
 * окремо в боковому меню також імпорт накладної та оприбуткувати вручну
 * та інвентаризація").
 *
 * The same form the «Оприбуткувати» button on Залишки opens — a second way
 * in, not a second implementation. For a storekeeper this is not one
 * button on a stock-levels screen, it is a thing they do several times a
 * day, so it earns a place in the menu.
 */
export default function ReceiveStockPage() {
  const t = useTranslations('inventory');
  const canAdjustStock = useHasPermission('stock:adjust');

  // Fails closed while permissions load, same as the tab bar above it.
  if (!canAdjustStock) return <p className="text-sm text-muted-foreground">{t('receiveStockNoPermission')}</p>;

  return (
    <Card className="max-w-3xl">
      <CardHeader>
        <CardTitle className="text-base">{t('receiveStock')}</CardTitle>
      </CardHeader>
      <CardContent>
        <ReceiveStockForm />
      </CardContent>
    </Card>
  );
}
