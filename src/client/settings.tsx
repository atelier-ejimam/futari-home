import { useEffect, useState, type FormEvent, type JSX } from 'react';
import { ArrowRight, Bell, BellOff, Check, ChevronDown, Download, LogOut } from 'lucide-react';
import type { Household, Member, MemberId, Product, Routine } from '../shared/types';
import { api } from './api';
import { todayJst } from '../shared/planner';
import type { Mutate } from './forms';
import { ErrorBox, Field, Sheet, NumberField } from './ui';

const dayNames = ['月', '火', '水', '木', '金', '土', '日'];

function message(error: unknown) {
  return error instanceof Error ? error.message : '保存できませんでした。';
}

function publicKeyBytes(value: string): Uint8Array {
  const normalized = value.replace(/-/g, '+').replace(/_/g, '/');
  const binary = atob(normalized + '='.repeat((4 - normalized.length % 4) % 4));
  return Uint8Array.from(binary, (character) => character.charCodeAt(0));
}

function errorMessage(error: unknown) {
  if (error instanceof Error && error.message) return error.message;
  return '通知を設定できませんでした。もう一度お試しください。';
}

export function SettingsForm({ state, me, local, pushReady, pushKey, mutate, onClose }: {
  state: Household;
  me: MemberId;
  local: boolean;
  pushReady: boolean;
  pushKey: string | null;
  mutate: Mutate;
  onClose: () => void;
}): JSX.Element {
  const member = state.members.find((item) => item.id === me)!;
  const [profile, setProfile] = useState<Member>(() => ({ ...member, routines: member.routines.map((routine) => ({ ...routine })) }));
  const [error, setError] = useState('');
  const [pushError, setPushError] = useState('');
  const [busy, setBusy] = useState(false);
  const [pushBusy, setPushBusy] = useState(false);
  const [backupBusy, setBackupBusy] = useState(false);
  const [permission, setPermission] = useState(() => typeof Notification === 'undefined' ? 'unsupported' : Notification.permission);
  const [thisDeviceSubscribed, setThisDeviceSubscribed] = useState(false);
  const [testMessage, setTestMessage] = useState('');
  const pushSupported = typeof Notification !== 'undefined' && typeof navigator !== 'undefined' && 'serviceWorker' in navigator && 'PushManager' in window;

  useEffect(() => {
    let current = true;
    async function readSubscription() {
      if (!pushSupported) {
        if (current) setThisDeviceSubscribed(false);
        return;
      }
      try {
        const registration = await navigator.serviceWorker.getRegistration('/');
        const subscription = await registration?.pushManager.getSubscription();
        if (current) setThisDeviceSubscribed(!!subscription);
      } catch {
        if (current) setThisDeviceSubscribed(false);
      }
    }
    void readSubscription();
    return () => { current = false; };
  }, [pushSupported]);

  function updateProfile(changes: Partial<Member>) {
    setProfile((current) => ({ ...current, ...changes }));
  }
  function updateRoutine(index: number, changes: Partial<Routine>) {
    setProfile((current) => ({ ...current, routines: current.routines.map((routine, i) => i === index ? { ...routine, ...changes } : routine) }));
  }
  function copyWeekdays() {
    const source = profile.routines[0];
    setProfile((current) => ({ ...current, routines: current.routines.map((routine, index) => index > 0 && index < 5 ? { ...source, weekend: routine.weekend } : routine) }));
  }
  function copySaturdayToSunday() {
    const source = profile.routines[5];
    setProfile((current) => ({ ...current, routines: current.routines.map((routine, index) => index === 6 ? { ...source, weekend: routine.weekend } : routine) }));
  }

  async function saveProfile(event: FormEvent) {
    event.preventDefault();
    setError('');
    setBusy(true);
    try {
      await mutate('profile', {
        name: profile.name,
        avatar: profile.avatar,
        color: profile.color,
        routines: profile.routines,
        notifications: profile.notifications,
        onboarded: true,
      });
      onClose();
    } catch (reason) {
      setError(message(reason));
    } finally {
      setBusy(false);
    }
  }

  async function enablePush() {
    setPushError('');
    setTestMessage('');
    if (local || !pushReady || !pushKey) {
      setPushError(local ? 'ローカル確認用ではPushを登録できません。本番環境の設定後にお使いください。' : 'Pushの配信設定を準備中です。');
      return;
    }
    if (!('serviceWorker' in navigator) || !('PushManager' in window) || typeof Notification === 'undefined') {
      setPushError('このブラウザではWeb Pushを利用できません。アプリ内のお知らせは引き続き使えます。');
      return;
    }
    if (/iPhone|iPad|iPod/i.test(navigator.userAgent) && !standalone) {
      setPushError('iPhone・iPadでは、先にSafariの共有メニューからホーム画面へ追加し、そのアイコンから開いてください。');
      return;
    }
    setPushBusy(true);
    try {
      const currentPermission = Notification.permission === 'default' ? await Notification.requestPermission() : Notification.permission;
      setPermission(currentPermission);
      if (currentPermission !== 'granted') throw new Error(currentPermission === 'denied' ? '通知が許可されていません。ブラウザの設定から変更できます。' : '通知の許可を確認できませんでした。');
      const registration = await navigator.serviceWorker.register('/sw.js');
      await navigator.serviceWorker.ready;
      const subscription = await registration.pushManager.getSubscription() ?? await registration.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: publicKeyBytes(pushKey) as BufferSource,
      });
      await api('/push/subscribe', subscription.toJSON());
      await mutate('profile', { ...profile, notifications: true, onboarded: true });
      updateProfile({ notifications: true });
      setThisDeviceSubscribed(true);
      setTestMessage('通知を有効にしました。必要ならテスト通知を送ってください。');
    } catch (reason) {
      setPushError(errorMessage(reason));
    } finally {
      setPushBusy(false);
    }
  }

  async function disablePush() {
    setPushError('');
    setTestMessage('');
    setPushBusy(true);
    try {
      const registration = 'serviceWorker' in navigator ? await navigator.serviceWorker.getRegistration('/') : undefined;
      const subscription = await registration?.pushManager.getSubscription();
      if (subscription) {
        await api('/push/unsubscribe', { endpoint: subscription.endpoint });
        await subscription.unsubscribe();
      }
      setThisDeviceSubscribed(false);
      setTestMessage('この端末のPush通知を停止しました。');
    } catch (reason) {
      setPushError(errorMessage(reason));
    } finally {
      setPushBusy(false);
    }
  }

  async function sendTestPush() {
    setPushError('');
    setTestMessage('');
    setPushBusy(true);
    try {
      await api('/push/test', {});
      setTestMessage('テスト通知を依頼しました。端末への到達には時間がかかる場合があります。');
    } catch (reason) {
      setPushError(errorMessage(reason));
    } finally {
      setPushBusy(false);
    }
  }

  async function downloadBackup() {
    setError('');
    setBackupBusy(true);
    try {
      const headers: Record<string, string> = {};
      if (import.meta.env.DEV) headers['X-Dev-Member'] = sessionStorage.getItem('futari-dev-member') ?? 'a';
      const response = await fetch('/api/v1/backup', { credentials: 'same-origin', cache: 'no-store', headers });
      if (!response.ok) throw new Error(response.status === 401 ? 'ログインの有効期限が切れています。再ログインしてください。' : 'バックアップを取得できませんでした。');
      const contentType = response.headers.get('Content-Type') ?? '';
      if (!contentType.includes('application/json')) throw new Error('バックアップの形式を確認できませんでした。');
      const blob = await response.blob();
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement('a');
      anchor.href = url;
      anchor.download = `futari-backup-${todayJst()}.json`;
      document.body.appendChild(anchor);
      anchor.click();
      anchor.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
      setTestMessage('バックアップをダウンロードしました。');
    } catch (reason) {
      setError(message(reason));
    } finally {
      setBackupBusy(false);
    }
  }

  const standalone = typeof window !== 'undefined' && (window.matchMedia('(display-mode: standalone)').matches || (navigator as Navigator & { standalone?: boolean }).standalone === true);

  return <Sheet title="設定" onClose={onClose}>
    <form className="form" onSubmit={saveProfile}>
      <Field label="呼び名"><input required maxLength={40} value={profile.name} onChange={(event) => updateProfile({ name: event.target.value })} placeholder="画面に表示する名前"/></Field>
      <details className="settings-block">
        <summary className="section-head"><div><h3>表示設定</h3></div><ChevronDown size={18}/></summary>
        <div className="field-row">
          <Field label="アイコン"><input maxLength={8} value={profile.avatar} onChange={(event) => updateProfile({ avatar: event.target.value })} aria-label="プロフィールのアイコン"/></Field>
          <Field label="テーマカラー"><input type="color" value={profile.color} onChange={(event) => updateProfile({ color: event.target.value })}/></Field>
        </div>
      </details>

      <details className="settings-block" aria-labelledby="routine-heading">
        <summary className="section-head"><div><h3 id="routine-heading">生活時間</h3></div><ChevronDown size={18}/></summary>
        <p className="form-note">外出と帰宅をどちらも00:00にすると、在宅の休日として扱います。</p>
        <div className="settings-copy-row">
          <button type="button" className="secondary-button" onClick={copyWeekdays}>月曜を平日にコピー</button>
          <button type="button" className="secondary-button" onClick={copySaturdayToSunday}>土曜を日曜へコピー</button>
        </div>
        <div className="routine-list">
          {profile.routines.map((routine, index) => <details className="routine-card" key={dayNames[index]}>
            <summary><strong>{dayNames[index]}曜日</strong><span>帰宅 {routine.home}・{routine.capacity}分</span><ChevronDown size={16}/></summary>
            <header><label className="check-field"><input type="checkbox" checked={routine.weekend} onChange={(event) => updateRoutine(index, { weekend: event.target.checked })}/>休日として扱う</label></header>
            <div className="field-row">
              <Field label="起床"><input type="time" required value={routine.wake} onChange={(event) => updateRoutine(index, { wake: event.target.value })} onInput={(event) => updateRoutine(index, { wake: event.currentTarget.value })}/></Field>
              <Field label="外出"><input type="time" required value={routine.leave} onChange={(event) => updateRoutine(index, { leave: event.target.value })} onInput={(event) => updateRoutine(index, { leave: event.currentTarget.value })}/></Field>
            </div>
            <div className="field-row">
              <Field label="帰宅"><input type="time" required value={routine.home} onChange={(event) => updateRoutine(index, { home: event.target.value })} onInput={(event) => updateRoutine(index, { home: event.currentTarget.value })}/></Field>
              <Field label="就寝"><input type="time" required value={routine.bed} onChange={(event) => updateRoutine(index, { bed: event.target.value })} onInput={(event) => updateRoutine(index, { bed: event.currentTarget.value })}/></Field>
            </div>
            <div className="field-row">
              <NumberField label="家事に使える時間（分）" value={routine.capacity} onChange={(capacity) => updateRoutine(index, { capacity })} min={0} max={480} step={5} required/>
              <label className="check-field routine-shopping"><input type="checkbox" checked={routine.shopping} onChange={(event) => updateRoutine(index, { shopping: event.target.checked })}/>帰宅前に買い物できる</label>
            </div>
          </details>)}
        </div>
      </details>

      <ErrorBox error={error}/>
      <button type="submit" className="primary-button" disabled={busy}>{busy ? '保存しています…' : '設定を保存'}<ArrowRight size={18}/></button>

      <section className="settings-block" aria-labelledby="push-heading">
        <div className="section-head"><div><h3 id="push-heading">通知</h3></div><Bell size={18}/></div>
        <div className="notification-status" role="status">
          {!pushSupported ? 'このブラウザはWeb Pushに対応していません。' : local ? 'ローカル確認用ではPushを登録できません。' : !pushReady || !pushKey ? 'サーバーのPush配信設定が未完了です。' : thisDeviceSubscribed ? permission === 'denied' ? 'この端末はPush登録済みですが、ブラウザ通知が拒否されています。' : 'この端末はPush購読済みです。' : permission === 'denied' ? 'ブラウザで通知が拒否されています。ブラウザ設定から変更できます。' : permission === 'granted' ? 'ブラウザの通知許可済みです。この端末はまだPush登録されていません。' : '通知はまだ許可されていません。'}
        </div>
        <div className="settings-copy-row">
          {!thisDeviceSubscribed
            ? <button type="button" className="primary-button" disabled={pushBusy || !pushSupported || local || !pushReady || !pushKey} onClick={enablePush}><Bell size={17}/>{pushBusy ? '設定しています…' : 'この端末で通知を有効にする'}</button>
            : <button type="button" className="secondary-button" disabled={pushBusy} onClick={disablePush}><BellOff size={17}/>{pushBusy ? '停止しています…' : 'この端末の通知を停止する'}</button>}
          <button type="button" className="secondary-button" disabled={pushBusy || local || !pushReady || !thisDeviceSubscribed} onClick={sendTestPush}><Check size={17}/>テスト通知を送る</button>
        </div>
        <p className="form-note">集中モードや通信状況により、通知が遅れたり届かない場合があります。</p>
        <ErrorBox error={pushError}/>
        {testMessage && <p className="form-success" role="status">{testMessage}</p>}
      </section>

      <details className="settings-block" aria-labelledby="pwa-heading">
        <summary className="section-head"><div><h3 id="pwa-heading">ホーム画面に追加</h3>{standalone && <p>ホーム画面から起動中</p>}</div><ChevronDown size={18}/></summary>
        <ol className="settings-steps"><li>Safariの共有ボタンを押す</li><li>「ホーム画面に追加」を選ぶ</li><li>追加したアイコンからfutariを開く</li><li>この画面で通知を有効にする</li></ol>
      </details>

      {local && <details className="settings-block">
        <summary className="section-head"><div><h3>表示するメンバー</h3></div><ChevronDown size={18}/></summary>
        <div className="settings-copy-row">{state.members.map((item) => <button className="secondary-button" type="button" key={item.id} onClick={() => { sessionStorage.setItem('futari-dev-member', item.id); location.reload(); }}>{item.name}として表示</button>)}</div>
      </details>}

      <details className="settings-block" aria-labelledby="data-heading">
        <summary className="section-head"><div><h3 id="data-heading">データとアカウント</h3></div><ChevronDown size={18}/></summary>
        <div className="settings-copy-row">
          <button className="secondary-button" type="button" disabled={backupBusy} onClick={downloadBackup}><Download size={17}/>{backupBusy ? '準備しています…' : 'バックアップをダウンロード'}</button>
          <a className="secondary-button" href="/cdn-cgi/access/logout"><LogOut size={17}/>ログアウト</a>
        </div>
      </details>

    </form>
  </Sheet>;
}

export function ProductForm({ product, mutate, onClose }: {
  product: Product;
  mutate: Mutate;
  onClose: () => void;
}): JSX.Element {
  const [title, setTitle] = useState(product.title);
  const [price, setPrice] = useState(product.price?.toString() ?? '');
  const [cycle, setCycle] = useState(product.cycle);
  const [lead, setLead] = useState(product.lead);
  const [nextCheck, setNextCheck] = useState(product.nextCheck);
  const [active, setActive] = useState(product.active);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  async function submit(event: FormEvent) {
    event.preventDefault();
    setError('');
    setBusy(true);
    try {
      await mutate('product', { id: product.id, title, price: price === '' ? null : Number(price), cycle, lead, nextCheck, active });
      onClose();
    } catch (reason) {
      setError(message(reason));
    } finally {
      setBusy(false);
    }
  }

  return <Sheet title="補充の設定" onClose={onClose}>
    <form className="form" onSubmit={submit}>
      <Field label="商品名"><input autoFocus required maxLength={100} value={title} onChange={(event) => setTitle(event.target.value)} placeholder="例：食器用洗剤"/></Field>
      <Field label="目安の価格（任意）"><div className="input-affix"><span>¥</span><input type="number" min="0" max="10000000" inputMode="numeric" placeholder="未入力" value={price} onChange={(event) => setPrice(event.target.value)}/></div></Field>
      <div className="field-row">
        <NumberField label="使用周期（日）" value={cycle} onChange={setCycle} min={1} max={365} required/>
        <NumberField label="何日前に確認？" value={lead} onChange={setLead} min={0} max={30} required/>
      </div>
      <Field label="次の在庫確認日"><input type="date" required value={nextCheck} onChange={(event) => setNextCheck(event.target.value)} onInput={(event) => setNextCheck(event.currentTarget.value)}/></Field>
      <label className="check-field"><input type="checkbox" checked={active} onChange={(event) => setActive(event.target.checked)}/>この商品の補充確認を続ける</label>
      <p className="form-note">価格が未入力でも設定できます。未入力は0円とは区別されます。</p>
      <ErrorBox error={error}/>
      <button className="primary-button" disabled={busy}>{busy ? '保存しています…' : '補充の設定を保存する'}<ArrowRight size={18}/></button>
    </form>
  </Sheet>;
}
