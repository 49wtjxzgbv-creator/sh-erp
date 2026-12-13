'use client';

import Link from 'next/link';
import { useTranslations } from 'next-intl';
import { GraduationCap, PlayCircle, ArrowRight } from 'lucide-react';
import { Card, CardContent } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { useTraining } from './training-provider';

/**
 * «Пройдіть навчання» on the landing page (2026-12-13 — "додай також на
 * дашборд рекомендацію пройти навчання").
 *
 * Pressing it runs the whole training, course after course — starting
 * at the first thing not yet done.
 *
 * The welcome dialog shows once per browser and is then gone forever;
 * the Навчання menu item is easy to never click. This sits where the day
 * starts and names the ONE course that comes next, because "finish the
 * training" is advice and "continue «Склад 02 — Заявки в цех», 2 of 5"
 * is a next action.
 *
 * Disappears for good once every course this person has is finished —
 * a permanent nudge on a screen opened twenty times a day stops being
 * read by the second day.
 */
export function TrainingNudge() {
  const t = useTranslations('training');
  const { courses, courseProgress, overallProgress, startEverything } = useTraining();
  const { done, total } = overallProgress();

  if (total === 0 || done >= total) return null;

  // The first course with anything left in it — the one already started
  // if there is one, since courses keep their order.
  const next = courses.find((course) => {
    const progress = courseProgress(course.id);
    return progress.done < progress.total;
  });
  if (!next) return null;

  const nextProgress = courseProgress(next.id);
  const started = nextProgress.done > 0;
  const pct = Math.round((done / total) * 100);

  return (
    <Card className="border-primary/40 bg-primary/5">
      <CardContent className="flex flex-wrap items-center justify-between gap-4 py-4">
        <div className="flex min-w-0 items-start gap-3">
          <div className="mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-primary/10 text-primary">
            <GraduationCap className="h-5 w-5" />
          </div>
          <div className="min-w-0">
            <p className="text-sm font-medium">{started ? t('nudgeResumeTitle') : t('nudgeStartTitle')}</p>
            <p className="truncate text-sm text-muted-foreground">{next.title}</p>
            <div className="mt-1.5 flex items-center gap-2">
              <div className="h-1.5 w-28 overflow-hidden rounded-full bg-secondary">
                <div className="h-full rounded-full bg-primary" style={{ width: `${pct}%` }} />
              </div>
              <span className="text-xs tabular-nums text-muted-foreground">{t('nudgeProgress', { done, total })}</span>
            </div>
          </div>
        </div>
        <div className="flex flex-wrap gap-2">
          {/*
            * The WHOLE training, not just this one course (2026-12-13 —
            * "там тільки по пунктах а не все навчання загалом"): it starts
            * where the person left off and rolls on course after course.
            * The next course's name above is context, not the scope.
            */}
          <Button size="sm" onClick={startEverything}>
            <PlayCircle className="mr-1.5 h-4 w-4" />
            {started ? t('nudgeContinueAll') : t('nudgeStartAll')}
          </Button>
          <Button asChild size="sm" variant="outline">
            <Link href="/training">
              {t('nudgeAllCourses')}
              <ArrowRight className="ml-1.5 h-3.5 w-3.5" />
            </Link>
          </Button>
        </div>
      </CardContent>
    </Card>
  );
}
