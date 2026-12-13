'use client';

import { useMemo } from 'react';
import { useTranslations } from 'next-intl';
import { useMyPermissions } from '@/lib/hooks/use-roles';
import { buildCourses } from './courses';
import type { TrainingCourse } from './training-types';

/**
 * The course list for THIS person, in THEIR language.
 *
 * Two filters, both of them the point of this hook: the copy comes from
 * `trainingCourses` in messages (four languages), and a course only
 * appears if its own screens are reachable with the permissions the
 * person holds. Before this, a storekeeper opened Навчання and found 27
 * courses about the catalogue, specifications, orders, production and
 * finance — none of which are in her menu — and nothing about заявки,
 * вхідні документи, оприбуткування or інвентаризація, which are her
 * whole day.
 *
 * While permissions are still loading, only the ungated courses show,
 * rather than flashing the full list and then taking most of it away.
 */
export function useRoleCourses(): TrainingCourse[] {
  const t = useTranslations('trainingCourses');
  const { data } = useMyPermissions();

  return useMemo(() => {
    const granted = new Set(data?.permissionKeys ?? []);
    return buildCourses(t as (key: string) => string, (permission) => granted.has(permission));
  }, [t, data]);
}
