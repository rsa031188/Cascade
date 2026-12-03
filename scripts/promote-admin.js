require('dotenv').config();
const path = require('node:path');
const readline = require('node:readline/promises');
const Database = require('better-sqlite3');

async function main() {
  const email = String(process.argv[2] || '').trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    console.error('Usage: npm run promote-admin -- user@example.com');
    process.exitCode = 2;
    return;
  }
  const configured = process.env.DATABASE_PATH || path.join(__dirname, '..', 'data', 'cascade.sqlite');
  const dbPath = path.isAbsolute(configured) ? configured : path.resolve(__dirname, '..', configured);
  const db = new Database(dbPath);
  try {
    const user = db.prepare('SELECT id, name, email, global_role FROM users WHERE email = ?').get(email);
    if (!user) throw new Error(`No registered account found for ${email}. Create and verify the account first.`);
    if (user.global_role === 'admin') { console.log(`${user.email} is already a global administrator.`); return; }
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
    try {
      const answer = await rl.question(`Grant global administrator to ${user.name} <${user.email}>? Type PROMOTE to confirm: `);
      if (answer !== 'PROMOTE') { console.log('No changes made.'); return; }
    } finally { rl.close(); }
    db.prepare("UPDATE users SET global_role = 'admin' WHERE id = ?").run(user.id);
    console.log(`Global administrator granted to ${user.email}.`);
  } finally { db.close(); }
}
main().catch(error => { console.error(error.message); process.exitCode = 1; });
