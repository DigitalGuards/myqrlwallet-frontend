/**
 * The version in package.json, written into the build by config/vite.config.ts
 * and into the tests by jest.config.cjs.
 */
declare const __QRL_APP_VERSION__: string;

export const APP_VERSION: string = __QRL_APP_VERSION__;
