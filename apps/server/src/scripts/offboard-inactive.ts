// Repeatable cleanup: offboards every inactive account (disabled, or isActive = false) still wired into Orbit.
// Never runs automatically: only an admin offboards people. This finishes the job for accounts disabled before that existed.
//   npx tsx src/scripts/offboard-inactive.ts    runs it and prints how many accounts were offboarded
import { prisma } from '@orbit/db';
import { reconcileInactiveUsers } from '../services/offboarding.js';

reconcileInactiveUsers(undefined, 100000)
  .then((n) => console.log(`${n} inactive account(s) offboarded`))
  .catch((err) => {
    console.error(err);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
