import QRCode from 'qrcode';
import { getSecret, setSecret } from './secrets';
import { CodaError } from './store';
import { str } from '../shared/models';
import type { AccountInfo } from '../shared/types';
import type { PluginManager } from './plugins/manager';
import { cancelWebSession } from './plugins/web';

interface Account {
  id: string;
  provider: string;
  userID: string;
  nickname: string;
  credentials: Record<string, string>;
  membership?: any;
  avatarURL?: string;
}

interface Saved { accounts: Account[]; active: Record<string, string> }

const FORM_TIMEOUT = 10 * 60 * 1000;

export function credentialsOf(v: any): Record<string, string> {
  const out: Record<string, string> = {};
  if (v && typeof v === 'object') for (const [k, x] of Object.entries(v)) if (typeof x === 'string' || typeof x === 'number') out[k] = String(x);
  return out;
}

function withUser(a: Account) {
  const c = { ...a.credentials };
  if (!c.userid && a.userID && Object.keys(c).length) c.userid = a.userID;
  return c;
}

export class Accounts {
  private saved: Saved;
  private sessions = new Map<string, Promise<void>>();
  private refreshTimers = new Map<string, NodeJS.Timeout>();
  onChange: () => void = () => {};

  constructor(private plugins: PluginManager) {
    this.saved = getSecret<Saved>('accounts', { accounts: [], active: {} });
  }

  private persist() { setSecret('accounts', this.saved); this.onChange(); }

  list(): AccountInfo[] {
    return this.saved.accounts.map((a) => ({
      id: a.id, provider: a.provider, userID: a.userID, nickname: a.nickname, avatarURL: a.avatarURL,
      membership: typeof a.membership?.membership === 'string' ? a.membership.membership : undefined,
      active: this.saved.active[a.provider] === a.id,
    }));
  }

  active(provider: string): Account | undefined {
    const id = this.saved.active[provider];
    return id ? this.saved.accounts.find((a) => a.id === id) : undefined;
  }

  userId(provider: string) { return this.active(provider)?.userID ?? ''; }

  /** Every platform call waits until the plugin has seen the current session. */
  ready(provider: string) { return this.sessions.get(provider) ?? Promise.resolve(); }

  private push(provider: string, member: string, args: any[] = []) {
    const prev = this.ready(provider);
    const next = prev.then(async () => {
      const rt = this.plugins.runtime(provider);
      if (rt?.has(provider, 'auth@1', member)) await rt.invoke(provider, 'auth@1', member, args).catch(() => {});
    });
    this.sessions.set(provider, next);
    return next;
  }

  restore(provider: string) {
    const a = this.active(provider);
    if (!a) return;
    void this.push(provider, 'restoreSession', [withUser(a)]).then(() => this.refresh(provider));
  }

  private async refresh(provider: string) {
    clearTimeout(this.refreshTimers.get(provider));
    const a = this.active(provider);
    const rt = this.plugins.runtime(provider);
    if (!a || !rt) return;
    const creds = withUser(a);
    if (rt.has(provider, 'auth@1', 'refreshSession')) {
      try {
        const v = await rt.invoke(provider, 'auth@1', 'refreshSession', [creds]);
        if (this.active(provider) !== a) return;
        const renewed = credentialsOf(v?.credentials);
        if (Object.keys(renewed).length && JSON.stringify(renewed) !== JSON.stringify(creds)) {
          a.credentials = renewed;
          this.persist();
          await this.push(provider, 'restoreSession', [withUser(a)]);
        }
        const next = Number(v?.nextCheckSeconds);
        if (next > 0) this.refreshTimers.set(provider, setTimeout(() => void this.refresh(provider), Math.min(Math.max(next, 60), 3600) * 1000));
      } catch {
        this.refreshTimers.set(provider, setTimeout(() => void this.refresh(provider), 300000));
      }
    }
    if (rt.has(provider, 'auth@1', 'getProfile')) {
      try {
        const p = await rt.invoke(provider, 'auth@1', 'getProfile', [withUser(a)]);
        if (str(p?.userId) === a.userID) {
          a.nickname = str(p.nickname) || a.nickname;
          a.avatarURL = str(p.avatarUrl) || a.avatarURL;
          this.persist();
        }
      } catch {}
    }
    if (rt.has(provider, 'auth@1', 'getMembership')) {
      try {
        const v = await rt.invoke(provider, 'auth@1', 'getMembership', [withUser(a)]);
        const name = typeof v === 'string' ? v : str(v?.name) || (v?.isMember === false ? '非会员' : '');
        if (name) {
          a.membership = { membership: name, checkedAt: (Date.now() - Date.UTC(2001, 0, 1)) / 1000 };
          this.persist();
        }
      } catch {}
    }
  }

  beginLogin(provider: string) {
    const rt = this.plugins.runtime(provider);
    if (rt) this.plugins.signingIn.add(rt.manifest.id);
  }

  endLogin(provider: string, key?: string) {
    const rt = this.plugins.runtime(provider);
    if (!rt) return;
    this.plugins.signingIn.delete(rt.manifest.id);
    cancelWebSession();
    if (key && rt.has(provider, 'auth@1', 'cancelQr')) void rt.invoke(provider, 'auth@1', 'cancelQr', [key]).catch(() => {});
    if (rt.has(provider, 'auth@1', 'cancelLogin')) void rt.invoke(provider, 'auth@1', 'cancelLogin').catch(() => {});
  }

  private async call(provider: string, member: string, args: any[] = [], timeout?: number) {
    await this.ready(provider);
    const rt = this.plugins.require(provider);
    if (!rt.has(provider, 'auth@1', member)) throw new CodaError('unsupported', '该平台不支持这种登录方式');
    return rt.invoke(provider, 'auth@1', member, args, timeout);
  }

  async createQr(provider: string, channel?: string) {
    const v = await this.call(provider, 'createQr', channel ? [channel] : []);
    const key = str(v?.key);
    if (!key) throw new Error('平台没有返回二维码');
    let image = '';
    if (str(v.imageBase64)) image = str(v.imageBase64).startsWith('data:') ? str(v.imageBase64) : `data:image/png;base64,${v.imageBase64}`;
    else if (str(v.url)) image = await QRCode.toDataURL(str(v.url), { width: 440, margin: 1 });
    return { key, image, prompt: str(v.prompt) };
  }

  async checkQr(provider: string, key: string) {
    const v = await this.call(provider, 'checkLogin', [key]);
    const status = str(v?.status) || 'waiting';
    if (status === 'confirmed') {
      await this.confirm(provider, v);
      return { status };
    }
    return { status, message: str(v?.message) };
  }

  async sendSms(provider: string, phone: string) {
    const v = await this.call(provider, 'sendSmsCode', [{ phone, countryCode: '86' }], FORM_TIMEOUT);
    return Number(v?.resendSeconds) || 60;
  }

  async smsLogin(provider: string, phone: string, code: string) {
    await this.confirm(provider, await this.call(provider, 'smsLogin', [{ phone, countryCode: '86', code }], FORM_TIMEOUT));
  }

  async webLogin(provider: string) {
    await this.confirm(provider, await this.call(provider, 'webLogin', [{}], FORM_TIMEOUT));
  }

  private async confirm(provider: string, v: any) {
    const credentials = credentialsOf(v?.credentials);
    if (!Object.keys(credentials).length) throw new Error('平台没有返回登录凭证');
    let nickname = str(v?.nickname) || credentials.nickname || '';
    let userID = credentials.userid || '';
    let avatarURL = credentials.avatar || undefined;
    const rt = this.plugins.require(provider);
    if (rt.has(provider, 'auth@1', 'getProfile')) {
      const p = await rt.invoke(provider, 'auth@1', 'getProfile', [credentials]);
      if (str(p?.userId)) {
        userID = str(p.userId);
        nickname = str(p.nickname) || nickname;
        avatarURL = str(p.avatarUrl) || avatarURL;
      }
    }
    if (!userID) throw new Error('登录信息无效');
    const account: Account = { id: `${provider}:${userID}`, provider, userID, nickname: nickname || userID, credentials, avatarURL };
    this.saved.accounts = [...this.saved.accounts.filter((a) => a.id !== account.id), account];
    this.saved.active[provider] = account.id;
    this.persist();
    await this.push(provider, 'restoreSession', [withUser(account)]);
    void this.refresh(provider);
  }

  async use(id: string) {
    const a = this.saved.accounts.find((x) => x.id === id);
    if (!a) throw new Error('账号不存在');
    this.saved.active[a.provider] = id;
    this.persist();
    await this.push(a.provider, 'restoreSession', [withUser(a)]);
    void this.refresh(a.provider);
  }

  async signOut(provider: string) {
    delete this.saved.active[provider];
    clearTimeout(this.refreshTimers.get(provider));
    this.persist();
    await this.push(provider, 'logout');
  }

  async remove(id: string) {
    const a = this.saved.accounts.find((x) => x.id === id);
    if (!a) return;
    const rt = this.plugins.runtime(a.provider);
    if (rt?.has(a.provider, 'auth@1', 'revoke')) await rt.invoke(a.provider, 'auth@1', 'revoke', [withUser(a)]).catch(() => {});
    this.saved.accounts = this.saved.accounts.filter((x) => x.id !== id);
    if (this.saved.active[a.provider] === id) await this.signOut(a.provider);
    else this.persist();
  }

  exportData(): string {
    if (!this.saved.accounts.length) throw new Error('还没有可导出的账号');
    const known = new Set(['汽水会员', '波点会员', '波点大会员', '会员状态未知', '非会员', '音乐包', '黑胶VIP', '黑胶SVIP', '绿钻', '豪华绿钻', '超级会员', 'VIP会员', '豪华VIP', '超级VIP']);
    const accounts = this.saved.accounts.map((a) => (a.membership && !known.has(a.membership.membership) ? { ...a, membership: undefined } : a));
    return JSON.stringify({ format: 'coda-login', version: 1, accounts }, null, 2);
  }

  importData(text: string): number {
    let doc: any;
    try { doc = JSON.parse(text); } catch { throw new Error('不是有效的登录数据'); }
    if (doc?.format !== 'coda-login' || doc.version !== 1 || !Array.isArray(doc.accounts) || !doc.accounts.length || doc.accounts.length > 100) throw new Error('不是有效的登录数据');
    const seen = new Set<string>();
    const incoming: Account[] = doc.accounts.map((x: any) => {
      const a: Account = { id: str(x.id), provider: str(x.provider), userID: str(x.userID), nickname: str(x.nickname), credentials: credentialsOf(x.credentials), membership: x.membership, avatarURL: x.avatarURL };
      if (!a.userID || a.userID === '0' || a.id !== `${a.provider}:${a.userID}` || seen.has(a.id) || withUser(a).userid !== a.userID) throw new Error('登录数据内容无效');
      seen.add(a.id);
      return a;
    });
    const activeIds = new Set(Object.values(this.saved.active));
    const fresh = incoming.filter((a) => !activeIds.has(a.id));
    const ids = new Set(fresh.map((a) => a.id));
    this.saved.accounts = [...this.saved.accounts.filter((a) => !ids.has(a.id)), ...fresh];
    for (const a of fresh) {
      if (!this.saved.active[a.provider]) {
        this.saved.active[a.provider] = a.id;
        this.restore(a.provider);
      }
    }
    this.persist();
    return fresh.length;
  }
}
