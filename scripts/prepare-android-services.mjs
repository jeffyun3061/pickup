import { constants, copyFileSync, statSync } from 'node:fs';

// EAS file variable for the Android client only. Never bundle the FCM service account.
if (process.env.EAS_BUILD_PLATFORM === 'android') {
  const source = process.env.GOOGLE_SERVICES_JSON;
  const destination = new URL('../android/app/google-services.json', import.meta.url);
  try {
    if (!source || !statSync(source).isFile()) throw new Error();
    copyFileSync(source, destination, constants.COPYFILE_EXCL);
  } catch {
    console.error('Android build requires a GOOGLE_SERVICES_JSON file variable and a clean checkout.');
    process.exitCode = 1;
  }
}
