// Import with `const Sentry = require("@sentry/nestjs");` if you are using CJS
import * as Sentry from "@sentry/nestjs";

Sentry.init({
  dsn: "https://06f3adcd90c6045c383224277342db74@o4511258761035776.ingest.de.sentry.io/4511259207532624",
  // Setting this option to true will send default PII data to Sentry.
  // For example, automatic IP address collection on events
  sendDefaultPii: true,
  tracesSampleRate: process.env.NODE_ENV === 'production' ? 0.1 : 0,
  environment: process.env.NODE_ENV ?? 'development',
});

// if (process.env.SENTRY_DSN && process.env.NODE_ENV === 'production') {
//   Sentry.init({
//     dsn: process.env.SENTRY_DSN,
//     environment: process.env.NODE_ENV ?? 'development',
//     tracesSampleRate: process.env.NODE_ENV === 'production' ? 0.1 : 0,
//   });
// }
