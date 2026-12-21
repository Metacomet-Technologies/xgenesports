// Minimal Discord REST client for the invite challenge bot.

const API = 'https://discord.com/api/v10';

export class DiscordApi {
  constructor(token) {
    this.token = token;
  }

  async request(method, path, body, { reason, retry = true } = {}) {
    const headers = {
      Authorization: `Bot ${this.token}`,
      'User-Agent': 'DiscordBot (https://xgenesports.com, 1.0)',
    };
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    if (reason) headers['X-Audit-Log-Reason'] = encodeURIComponent(reason);
    const res = await fetch(`${API}${path}`, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    if (res.status === 429 && retry) {
      const data = await res.json().catch(() => ({}));
      const wait = Math.min(Number(data.retry_after || 1), 5) * 1000;
      await new Promise((r) => setTimeout(r, wait));
      return this.request(method, path, body, { reason, retry: false });
    }
    if (res.status === 404) return null;
    if (!res.ok) {
      const text = await res.text().catch(() => '');
      throw new Error(`Discord ${method} ${path} failed: ${res.status} ${text.slice(0, 300)}`);
    }
    if (res.status === 204) return null;
    return res.json();
  }

  /** Every member of the server. Needs the Server Members privileged intent. */
  async listMembers(guildId) {
    const all = [];
    let after = '0';
    for (let page = 0; page < 40; page++) {
      const batch = await this.request('GET', `/guilds/${guildId}/members?limit=1000&after=${after}`);
      if (!batch || batch.length === 0) break;
      all.push(...batch);
      if (batch.length < 1000) break;
      after = batch[batch.length - 1].user.id;
    }
    return all;
  }

  /** Every active invite. Needs the Manage Server permission. */
  listInvites(guildId) {
    return this.request('GET', `/guilds/${guildId}/invites`);
  }

  /** Needs Manage Roles, and the bot's own role above the one it gives. */
  addRole(guildId, userId, roleId, reason) {
    return this.request('PUT', `/guilds/${guildId}/members/${userId}/roles/${roleId}`, undefined, { reason });
  }

  removeRole(guildId, userId, roleId, reason) {
    return this.request('DELETE', `/guilds/${guildId}/members/${userId}/roles/${roleId}`, undefined, { reason });
  }

  /** A role that only changes how someone looks: it carries no permissions and can't be pinged. */
  createRole(guildId, { name, color, hoist }, reason) {
    return this.request('POST', `/guilds/${guildId}/roles`, { name, color, hoist, mentionable: false, permissions: '0' }, { reason });
  }

  setRolePositions(guildId, positions) {
    return this.request('PATCH', `/guilds/${guildId}/roles`, positions);
  }

  listRoles(guildId) {
    return this.request('GET', `/guilds/${guildId}/roles`);
  }

  /** The next messages after an ID, or the latest one when there is no ID yet. */
  listMessages(channelId, after) {
    const query = after === null ? 'limit=1' : `limit=100&after=${after}`;
    return this.request('GET', `/channels/${channelId}/messages?${query}`);
  }

  getApplication() {
    return this.request('GET', '/applications/@me');
  }

  getInvite(code) {
    return this.request('GET', `/invites/${encodeURIComponent(code)}`);
  }

  createInvite(channelId, reason) {
    return this.request(
      'POST',
      `/channels/${channelId}/invites`,
      { max_age: 0, max_uses: 0, unique: true },
      { reason }
    );
  }

  sendMessage(channelId, content, allowedUserIds = [], components = undefined) {
    return this.request('POST', `/channels/${channelId}/messages`, {
      content,
      allowed_mentions: { parse: [], users: allowedUserIds },
      components,
    });
  }

  async sendDirectMessage(userId, content) {
    const channel = await this.request('POST', '/users/@me/channels', { recipient_id: userId });
    return this.sendMessage(channel.id, content);
  }

  registerGuildCommands(applicationId, guildId, commands) {
    return this.request('PUT', `/applications/${applicationId}/guilds/${guildId}/commands`, commands);
  }
}
