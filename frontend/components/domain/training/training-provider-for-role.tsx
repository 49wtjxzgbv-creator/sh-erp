'use client';

import { TrainingProvider } from './training-provider';
import { useRoleCourses } from './use-courses';

/**
 * Thin client wrapper so the app layout can stay structural: the course
 * list is now per-person (language + permissions), which needs hooks.
 */
export function TrainingProviderForRole({ children }: { children: React.ReactNode }) {
  const courses = useRoleCourses();
  return <TrainingProvider courses={courses}>{children}</TrainingProvider>;
}
