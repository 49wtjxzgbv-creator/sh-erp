import { useEffect } from 'react';
import { act, render, screen } from '@testing-library/react';
import { TrainingProvider, useTraining } from './training-provider';
import type { TrainingCourse } from './training-types';

jest.mock('next/navigation', () => ({
  useRouter: () => ({ push: jest.fn() }),
  usePathname: () => '/dashboard',
}));

const COURSES: TrainingCourse[] = [
  {
    id: 'a',
    title: 'A',
    description: '',
    steps: [
      { id: 'a1', title: 'A1', what: '', why: '', route: '/dashboard', mode: 'demo' },
      { id: 'a2', title: 'A2', what: '', why: '', route: '/dashboard', mode: 'demo' },
    ],
  },
  {
    id: 'b',
    title: 'B',
    description: '',
    steps: [{ id: 'b1', title: 'B1', what: '', why: '', route: '/dashboard', mode: 'demo' }],
  },
  {
    id: 'c',
    title: 'C',
    description: '',
    steps: [{ id: 'c1', title: 'C1', what: '', why: '', route: '/dashboard', mode: 'demo' }],
  },
];

let api: ReturnType<typeof useTraining>;

function Probe() {
  const training = useTraining();
  // Captured in an effect, not during render: the test drives the
  // provider through this handle, and assigning it while rendering is a
  // side effect React is allowed to run twice.
  useEffect(() => {
    api = training;
  });
  return (
    <span data-testid="state">
      {training.activeCourse?.id ?? 'none'}:{training.activeStep?.id ?? 'none'}
    </span>
  );
}

function renderProvider() {
  localStorage.clear();
  render(
    <TrainingProvider courses={COURSES}>
      <Probe />
    </TrainingProvider>,
  );
}

const state = () => screen.getByTestId('state').textContent;

/**
 * "коли натискаю почати навчання там тільки по пунктах а не все
 * навчання загалом" (2026-12-13): the dashboard's recommendation has to
 * run the WHOLE training, rolling from one course into the next, while
 * the Training Center's per-course buttons keep stopping at the end of
 * their own course.
 */
describe('TrainingProvider', () => {
  beforeEach(renderProvider);

  it('rolls from the last step of a course into the next one', () => {
    act(() => api.startEverything());
    expect(state()).toBe('a:a1');

    act(() => api.next());
    expect(state()).toBe('a:a2');

    act(() => api.next());
    expect(state()).toBe('b:b1');

    act(() => api.next());
    expect(state()).toBe('c:c1');
  });

  it('closes at the end of everything, not in the middle', () => {
    act(() => api.startEverything());
    for (let i = 0; i < 4; i += 1) act(() => api.next());
    expect(state()).toBe('none:none');
  });

  it('a single course still ends when it ends', () => {
    act(() => api.startCourse('a'));
    act(() => api.next());
    act(() => api.next());
    expect(state()).toBe('none:none');
  });

  it('starts where the person left off and skips what is already done', () => {
    // Finish course A the ordinary way.
    act(() => api.startCourse('a'));
    act(() => api.next());
    act(() => api.next());

    act(() => api.startEverything());
    expect(state()).toBe('b:b1');
  });

  /**
   * "обнули пройдення навчання у комірника" (2026-12-13). Progress is
   * per-browser localStorage, so this button is the only way there is.
   */
  it('forgets every course when the progress is reset', () => {
    act(() => api.startCourse('a'));
    act(() => api.next());
    act(() => api.next());
    expect(api.overallProgress().done).toBe(2);

    act(() => api.resetProgress());

    expect(api.overallProgress().done).toBe(0);
    expect(api.courseProgress('a')).toEqual({ done: 0, total: 2 });
    expect(state()).toBe('none:none');
    expect(localStorage.getItem('sh-erp-training-progress')).toBe('{}');
  });

  it('leaving mid-run stops the chain rather than jumping to the next course', () => {
    act(() => api.startEverything());
    act(() => api.exit());
    expect(state()).toBe('none:none');
  });
});
