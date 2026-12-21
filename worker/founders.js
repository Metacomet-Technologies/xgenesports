// The Founding Member role: in the server before 2027, and 5 invites that counted.
// There is no deadline for the invites. The bot gives the role but never takes it away.

export const FOUNDING_CUTOFF = '2027-01-01T05:00:00.000Z'; // midnight Eastern
export const FOUNDING_INVITES = 5;

/** Give the role to everyone in the server who has earned it and doesn't have it yet. */
export async function grantFoundingRole(db, api, cfg, members) {
  if (!cfg.foundingRoleId) return 0;
  const earned = (
    await db
      .prepare(
        `SELECT j.inviter_id AS user_id FROM invite_joins j JOIN members_seen s ON s.user_id = j.inviter_id
         WHERE j.status = 'qualified' AND s.first_seen_at < ? GROUP BY j.inviter_id HAVING COUNT(*) >= ?`
      )
      .bind(FOUNDING_CUTOFF, FOUNDING_INVITES)
      .all()
  ).results;
  const byId = new Map(members.map((m) => [m.user.id, m]));
  let given = 0;
  for (const { user_id: id } of earned) {
    const member = byId.get(id);
    if (!member || (member.roles || []).includes(cfg.foundingRoleId)) continue;
    await api.addRole(cfg.guildId, id, cfg.foundingRoleId, `Founding Member: here before 2027 and ${FOUNDING_INVITES} invites`);
    given++;
  }
  return given;
}

/** How far along a member is, or null if they joined too late to earn it. */
export async function foundingProgress(db, userId) {
  const row = await db
    .prepare(
      `SELECT (SELECT COUNT(*) FROM invite_joins WHERE inviter_id = s.user_id AND status = 'qualified') AS invites
       FROM members_seen s WHERE s.user_id = ? AND s.first_seen_at < ?`
    )
    .bind(userId, FOUNDING_CUTOFF)
    .first();
  return row ? { invites: row.invites } : null;
}
