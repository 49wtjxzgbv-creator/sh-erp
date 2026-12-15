import { positions } from './plural';

it('picks the right form for every ending', () => {
  expect(positions(1)).toBe('1 позиція');
  expect(positions(2)).toBe('2 позиції');
  expect(positions(4)).toBe('4 позиції');
  expect(positions(5)).toBe('5 позицій');
  expect(positions(0)).toBe('0 позицій');
});

/* The case a naive `n === 1` check always gets wrong. */
it('knows 11–14 take «позицій» whatever their last digit is', () => {
  expect(positions(11)).toBe('11 позицій');
  expect(positions(12)).toBe('12 позицій');
  expect(positions(13)).toBe('13 позицій');
  expect(positions(14)).toBe('14 позицій');
  expect(positions(21)).toBe('21 позиція'); // but 21 goes back to the singular form
  expect(positions(22)).toBe('22 позиції');
  expect(positions(111)).toBe('111 позицій');
  expect(positions(121)).toBe('121 позиція');
});
