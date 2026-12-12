import { registerHooks } from 'node:module';
import { neonConfig } from '/app/node_modules/@neondatabase/serverless/index.mjs';

neonConfig.fetchEndpoint = 'http://dealflow-fixture:8081/sql';
registerHooks({
  resolve(specifier, context, next) {
    if (specifier === '#config/arcjet.js') {
      return { shortCircuit: true, url: new URL('./arcjet-fixture.mjs', import.meta.url).href };
    }
    return next(specifier, context);
  },
});
