/* POST /api/auth/login — вход по email и паролю.
   После 5 неудачных попыток вход в аккаунт блокируется на 15 минут. */
import { route, body, db, send, problem, normEmail, verifyPassword, dummyHash, createSession, publicUser, ipKey, dailyCount, takeDaily } from '../_lib/server.js';

const MAX_FAILS = 5, LOCK_MINUTES = 15;
// неудачных входов с одного IP в сутки: против перебора паролей сразу ко многим аккаунтам
// и против блокировки чужих аккаунтов с одного адреса. С запасом — из-за общих IP у мобильных операторов
const FAILS_PER_IP = Number(process.env.LOGIN_FAIL_DAILY_LIMIT_IP || 100);

export default route(['POST'], async (req, res) => {
  const b = body(req);
  const email = normEmail(b.email);
  const password = String(b.password || '');
  const ipFails = ipKey(req, 'login-fail-ip');
  if ((await dailyCount(ipFails)) >= FAILS_PER_IP) return problem(res, 429, 'TOO_MANY', 'Too many attempts, try again later');
  const fail = async () => { await takeDaily(ipFails, FAILS_PER_IP); return problem(res, 401, 'INVALID_CREDENTIALS', 'Wrong email or password'); };
  const rows = email ? await db()`select id, email, name, password_hash, failed_logins, locked_until, email_verified_at, created_at
                                  from users where email = ${email}` : [];
  const user = rows[0];
  if (!user) {
    await verifyPassword(password, await dummyHash());
    return fail();
  }
  if (user.locked_until && new Date(user.locked_until) > new Date()) {
    res.setHeader('Retry-After', String(Math.ceil((new Date(user.locked_until) - Date.now()) / 1000)));
    return problem(res, 429, 'LOCKED', 'Too many attempts, try again later');
  }
  if (!(await verifyPassword(password, user.password_hash))) {
    await db()`update users set
                 failed_logins = case when failed_logins + 1 >= ${MAX_FAILS} then 0 else failed_logins + 1 end,
                 locked_until  = case when failed_logins + 1 >= ${MAX_FAILS} then now() + make_interval(mins => ${LOCK_MINUTES}) else locked_until end
               where id = ${user.id}`;
    return fail();
  }
  await db()`update users set failed_logins = 0, locked_until = null, last_login_at = now() where id = ${user.id}`;
  await createSession(req, res, user.id);
  send(res, 200, { user: publicUser(user) });
});
