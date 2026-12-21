import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fakeD1, fakeDiscord, member, oldId } from './helpers/fakes.mjs';
import { sync } from '../worker/sync.js';
import { handlePointCommand } from '../worker/point-commands.js';
import { handleInteraction } from '../worker/interactions.js';
import { SHOP_COMMANDS, balance, cleanRoleName, handleShopCommand, parseColor } from '../worker/shop.js';
import { rewardRoleIds, rolePositions } from '../worker/rewards.js';
import { readConfig } from '../worker/challenge.js';

const GUILD = '946360555797626890';
const [A, B, S] = [1, 2, 9].map(oldId);
const START = Date.parse('2026-12-21T15:00:00Z');

async function setup() {
  const discord = fakeDiscord();
  const DB = fakeD1();
  const env = {
    DB, GUILD_ID: GUILD, DISCORD_BOT_TOKEN: 't', DISCORD_APPLICATION_ID: 'app',
    ROLE_REQUESTS_CHANNEL_ID: '66', FOUNDING_ROLE_ID: '12',
  };
  const cfg = readConfig(env);
  // Owner is above the bot; everything else is below it.
  discord.roles = [
    { id: '1', name: '@everyone', position: 0 },
    { id: '10', name: 'Elite', position: 1 },
    { id: '11', name: 'Gold', position: 2 },
    { id: '12', name: 'Founding Member', position: 3 },
    { id: '13', name: 'XGeN', position: 12, tags: { bot_id: 'app' } },
    { id: '14', name: 'Owner', position: 13 },
  ];
  discord.members = [member(A), member(B)];
  let minute = 0;
  const tick = () => sync(env, new Date(START + 60000 * minute++));
  for (let i = 0; i < 4; i++) await tick();
  const give = (id, points) =>
    DB.raw
      .prepare("INSERT INTO point_events (user_id, event_key, kind, points, created_at) VALUES (?, ?, 'staff', ?, 'x')")
      .run(id, `t${Math.random()}`, points);
  const person = (id) => discord.members.find((m) => m.user.id === id);
  const run = (name, options = {}, user = A, handler = handleShopCommand) =>
    handler(env, cfg, {
      id: '1', guild_id: GUILD,
      member: { user: { id: user }, roles: [...(person(user)?.roles || [])], permissions: '0' },
      data: { name, options: Object.entries(options).map(([k, value]) => ({ name: k, value })) },
    });
  return { discord, DB, env, cfg, tick, give, run, person, ids: await rewardRoleIds(DB) };
}

const order = (discord) =>
  [...discord.roles].sort((a, b) => b.position - a.position || Number(a.id) - Number(b.id)).map((r) => r.name);

test('roles are made once, carry no permissions, and sit just below the bot', async () => {
  const { discord, tick } = await setup();
  await tick();
  assert.deepEqual(order(discord), [
    'Owner', 'XGeN',
    'Red Name', 'Orange Name', 'Yellow Name', 'Green Name', 'Cyan Name', 'Blue Name', 'Purple Name', 'Pink Name',
    'Founding Member', 'Legend', 'All-Star', 'Veteran', 'Regular', 'Gold', 'Elite', '@everyone',
  ]);
  const made = discord.roles.filter((r) => Number(r.id) > 9000);
  assert.ok(made.every((r) => r.permissions === '0' && r.mentionable === false));

  // A role staff delete is not made again, and doesn't break the rest.
  discord.roles = discord.roles.filter((r) => r.name !== 'Regular');
  await tick();
  assert.ok(!order(discord).includes('Regular'));
});

test('reward roles come from points earned, and spending never takes them away', async () => {
  const { discord, DB, tick, give, run, person, ids } = await setup();
  await tick();
  assert.deepEqual(person(A).roles, [], '650 points is not enough');
  give(A, 1850); // exactly 2,500 in total
  await tick();
  assert.deepEqual(person(A).roles, [ids.regular, ids.veteran]);
  await run('name-color', { color: 'blue' });
  assert.deepEqual(await balance(DB, A), { earned: 2500, left: 1500 });
  const puts = discord.rolePuts.length;
  await tick();
  assert.equal(discord.rolePuts.length, puts, 'nothing is given twice');
  assert.ok(person(A).roles.includes(ids.veteran));

  const text = await run('points', {}, A, handlePointCommand);
  assert.match(text, /You have \*\*2,500 points\*\* \(#1/);
  assert.match(text, /Left to spend: \*\*1,500\*\*/);
  assert.match(text, /at 5,000 points \(2,500 to go\)/);
  assert.ok(text.length < 2000);
});

test('name color: needs the points, charges once, switches for free, comes back after a rejoin', async () => {
  const { discord, DB, tick, give, run, person, ids } = await setup();
  assert.match(await run('name-color', { color: 'red' }), /costs \*\*1,000 points\*\* and you have \*\*650\*\*/);
  assert.match(await run('name-color', { color: 'none' }), /don't have a name color/);
  assert.deepEqual(person(A).roles, []);
  give(A, 1000);
  const [x, y] = await Promise.all([run('name-color', { color: 'red' }), run('name-color', { color: 'red' })]);
  assert.match(x + y, /cost 1,000 points/);
  assert.equal((await balance(DB, A)).left, 650);

  assert.doesNotMatch(await run('name-color', { color: 'blue' }), /cost/);
  assert.equal((await balance(DB, A)).left, 650);
  assert.ok(person(A).roles.includes(ids['color:blue']) && !person(A).roles.includes(ids['color:red']));

  person(A).roles = [];
  await tick();
  assert.ok(person(A).roles.includes(ids['color:blue']));

  await run('name-color', { color: 'none' });
  await tick();
  assert.ok(!person(A).roles.includes(ids['color:blue']));

  // A color role staff deleted can't take anyone's points.
  give(B, 5000);
  discord.roles = discord.roles.filter((r) => r.id !== ids['color:pink']);
  assert.match(await run('name-color', { color: 'pink' }, B), /isn't available/);
  assert.equal((await balance(DB, B)).left, 5650);
});

test('custom role requests: checks, points set aside, and refunds when the request cannot be posted', async () => {
  const { discord, DB, env, give, run } = await setup();
  assert.match(await run('custom-role', { name: 'Demo King' }), /costs \*\*5,000/);
  give(A, 5000);
  assert.match(await run('custom-role', { name: ' oWnEr ' }), /already a role/);
  assert.match(await run('custom-role', { name: 'Demo King', color: 'pink' }), /didn't work/);
  assert.match(await run('custom-role', { name: '\u200b \u200b' }), /2 to 32/);
  assert.equal((await balance(DB, A)).left, 5650);

  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url, o = {}) =>
    String(url).endsWith('/channels/66/messages') ? new Response('no access', { status: 403 }) : realFetch(url, o);
  await assert.rejects(run('custom-role', { name: 'Demo King' }));
  globalThis.fetch = realFetch;
  assert.equal((await balance(DB, A)).left, 5650, 'given back');

  assert.match(await run('custom-role', { name: '**Demo** <@1>', color: '#FF8800' }), /Staff will look/);
  assert.equal((await balance(DB, A)).left, 650);
  assert.match(discord.sent.at(-1).content, /\\\*\\\*Demo\\\*\\\* \\<\\@1\\>\*\* in #ff8800/);
  assert.deepEqual(discord.sent.at(-1).allowed_mentions, { parse: [], users: [] });
  assert.match(await run('custom-role', { name: 'Another' }), /still looking/);
  assert.equal(env.DB, DB);
});

test('approve and decline buttons: staff only, once, through the signed endpoint', async () => {
  const s = await setup();
  const { discord, DB, give, run, person, tick } = s;
  const keys = await crypto.subtle.generateKey({ name: 'Ed25519' }, true, ['sign', 'verify']);
  const env = { ...s.env, DISCORD_PUBLIC_KEY: Buffer.from(await crypto.subtle.exportKey('raw', keys.publicKey)).toString('hex') };
  const press = async (custom_id, permissions = String(1 << 5)) => {
    const body = JSON.stringify({ id: '1', type: 3, token: 'tok', guild_id: GUILD, member: { user: { id: S }, permissions }, data: { custom_id } });
    const sig = Buffer.from(await crypto.subtle.sign('Ed25519', keys.privateKey, new TextEncoder().encode('1' + body))).toString('hex');
    const waits = [];
    const res = await handleInteraction(
      new Request('https://x', { method: 'POST', body, headers: { 'X-Signature-Ed25519': sig, 'X-Signature-Timestamp': '1' } }),
      env,
      { waitUntil: (p) => waits.push(p) }
    );
    await Promise.all(waits);
    return res.json();
  };
  const buttons = () => discord.sent.at(-1).components[0].components.map((b) => b.custom_id);

  give(A, 5000);
  await run('custom-role', { name: 'Demo King', color: 'ff8800' });
  let [approve, decline] = buttons();
  assert.equal((await press(approve, '0')).data.content, 'Only staff can do that.');

  await press(decline);
  assert.equal((await balance(DB, A)).left, 5650);
  assert.match(discord.dms.at(-1), /said no/);
  await press(approve);
  assert.ok(!order(discord).includes('Demo King'), 'a declined request cannot be approved');

  await run('custom-role', { name: 'Demo King', color: 'ff8800' });
  [approve, decline] = buttons();
  discord.failRoleCreate = true;
  await press(approve);
  assert.match(discord.replies.at(-1), /didn't work/);
  discord.failRoleCreate = false;
  await Promise.all([press(approve), press(approve)]);
  await press(decline);
  const made = discord.roles.filter((r) => r.name === 'Demo King');
  assert.equal(made.length, 1);
  assert.equal(made[0].permissions, '0');
  assert.deepEqual(order(discord).slice(0, 4), ['Owner', 'XGeN', 'Demo King', 'Red Name']);
  assert.ok(person(A).roles.includes(made[0].id));
  assert.equal((await balance(DB, A)).left, 650);
  assert.match(discord.replies.at(-1), /Approved by/);
  person(A).roles = [];
  await tick();
  assert.ok(person(A).roles.includes(made[0].id));
  assert.match(await run('custom-role', { name: 'Second' }), /already have a custom role/);
  assert.match(await run('shop'), /custom role\*\*: 5,000 \(you have this\)/);
});

test('shop helpers and command limits', () => {
  assert.equal(parseColor(undefined), 0);
  assert.equal(parseColor('#000000'), 0x010101);
  assert.equal(parseColor('red'), null);
  assert.equal(cleanRoleName('  A \n\u202e B '), 'A B');
  for (const c of SHOP_COMMANDS) {
    assert.match(c.name, /^[a-z0-9-]{1,32}$/);
    for (const x of [c, ...(c.options || [])]) assert.ok(x.description.length <= 100, x.name);
  }
});

test('roles are put in order when there are more roles than positions below the bot', () => {
  // The live server on launch day: 20 roles below the bot, then 12 new ones all sharing position 1.
  const old = Array.from({ length: 20 }, (_, i) => ({ id: String(500 + ((i * 7) % 20)), position: 20 - i }));
  const made = Array.from({ length: 12 }, (_, i) => ({ id: String(900 + i), position: 1 }));
  const bot = { id: '700', position: 21 };
  const top = [...made.slice(4).map((r) => r.id), old[0].id, '903', '902', '901', '900'];
  const moved = rolePositions([...old, ...made, bot], bot, top);
  assert.ok(moved.every((p) => p.position >= 1 && p.position < bot.position));
  const sorted = [...moved].sort((a, b) => b.position - a.position || Number(a.id) - Number(b.id)).map((p) => p.id);
  assert.deepEqual(sorted, [...top, ...old.slice(1).map((r) => r.id)]);
  assert.deepEqual(rolePositions([...moved, bot], bot, top), [], 'nothing left to move');
});
