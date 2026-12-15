/** @type {import('jest').Config} */
module.exports = {
  preset: 'ts-jest',
  testEnvironment: 'jsdom',
  setupFilesAfterEnv: ['<rootDir>/jest.setup.ts'],
  moduleNameMapper: {
    '^@/(.*)$': '<rootDir>/$1',
  },
  testPathIgnorePatterns: ['<rootDir>/.next/', '<rootDir>/node_modules/'],
  // Jest's default transformIgnorePatterns excludes ALL of node_modules
  // from transforms, so a dependency that ships pure ESM (`export`/
  // `import`, no CJS build) hits Node's CJS `require()` loader
  // untransformed ("Unexpected token 'export'"). Each name below is
  // carved out so ts-jest still compiles it to CommonJS for the test run.
  //
  //   next-intl & friends — Next.js 16 upgrade (2026-10-31) bumped it to
  //     an ESM-only release.
  //   three — `three/examples/jsm/*` is ESM-only, and `lib/cad/tint-parts`
  //     (2026-12-15) is the first thing under test to import three.
  transformIgnorePatterns: ['/node_modules/(?!(three|next-intl|use-intl|intl-messageformat|@formatjs|icu-minify|@schummar)/)'],
  transform: {
    // tsconfig.json sets jsx: "preserve" (left for Next.js's own bundler to
    // transform) — ts-jest respects that by default, which means any .tsx
    // file imported into a test (even transitively, e.g. a .test.ts
    // importing a helper out of a component file) fails with "Unexpected
    // token '<'" because the JSX was never converted to JS. Override just
    // for the test run.
    '^.+\\.(t|j)sx?$': ['ts-jest', { tsconfig: { jsx: 'react-jsx' } }],
  },
};
