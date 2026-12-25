import { loadDirectContext, loadDirectThread, markDirectRead, sendDirectMessage } from '../../services/alumni/data';
import { setDirectUnreadCount } from '../../common/alumni-tab';

function displayMessages(messages) {
  return [...new Map(messages.map((message) => [message.id, message])).values()]
    .sort((a, b) => a.createdAt - b.createdAt || a.id.localeCompare(b.id))
    .map((message) => ({
      ...message,
      time: new Date(message.createdAt + 8 * 3600000).toISOString().slice(5, 16).replace('T', ' '),
    }));
}

Page({
  data: { thread: null, messages: [], text: '', canSend: false, loading: true, sending: false, older: false, loadingOlder: false, error: '', anchor: '' },

  onLoad({ id, targetType, targetId, activityId }) {
    this.threadId = id || '';
    this.target = { targetType, targetId, activityId: activityId || '' };
  },

  onShow() {
    this.visible = true;
    this.refresh();
    clearInterval(this.timer);
    this.timer = setInterval(() => this.refresh({ quiet: true }), 6000);
  },

  onHide() {
    this.visible = false;
    clearInterval(this.timer);
    this.loadToken = null;
  },

  onUnload() { this.onHide(); },

  async refresh({ append = false, quiet = false } = {}) {
    if (!this.visible || (append && (!this.cursor || this.data.loadingOlder)) ||
        (quiet && ((!this.threadId && !this.data.messages.length) || this.loadToken || this.data.sending))) return;
    const token = this.loadToken = {};
    if (append) this.setData({ loadingOlder: true, error: '' });
    else if (!quiet) this.setData({ loading: !this.data.thread, loadingOlder: false, error: '' });
    try {
      const cursor = append ? this.cursor : '';
      const page = this.threadId ? await loadDirectThread(this.threadId, cursor) : await loadDirectContext(this.target);
      if (!this.visible || this.loadToken !== token) return;
      if (page.items.length) this.threadId = page.thread.id;
      const previous = this.data.messages;
      const knownItems = new Set(previous.map((item) => item.id));
      const overlap = page.items.some((item) => knownItems.has(item.id));
      const rebuild = !append && (page.items.length === 0 || !overlap);
      if (append || !this.hasPage || rebuild) this.cursor = page.cursor || '';
      this.hasPage = true;
      const messages = displayMessages(rebuild ? page.items : [...previous, ...page.items]);
      const newest = messages[messages.length - 1];
      const newestChanged = newest && newest.id !== previous[previous.length - 1]?.id;
      this.setData({
        thread: page.thread, messages, older: Boolean(this.cursor),
        ...(append ? { anchor: previous.length ? 'message-' + previous[0].id : '' } :
          newestChanged || !previous.length ? { anchor: newest ? 'message-' + newest.id : '' } : {}),
      });

      const ids = page.items.filter((item) => item.unread).map((item) => item.id);
      if (ids.length && this.visible && this.threadId) {
        try {
          const unread = await markDirectRead(this.threadId, ids);
          if (this.visible && this.loadToken === token) setDirectUnreadCount(this, unread);
        } catch {
          // The next successful refresh can mark these messages read.
        }
      }
    } catch (error) {
      if (this.visible && this.loadToken === token && !quiet) this.setData({ error: error.message || '暂时无法读取私信' });
    } finally {
      if (this.loadToken === token) {
        this.loadToken = null;
        this.setData({ loading: false, loadingOlder: false });
      }
    }
  },

  loadOlder() { return this.refresh({ append: true }); },
  retry() { return this.refresh(); },

  input(event) {
    this.setData({ text: event.detail.value, canSend: Boolean(event.detail.value.trim()) });
  },

  async send() {
    const { text, sending, loading, thread } = this.data;
    const cleaned = text.trim();
    if (!cleaned || sending || loading || !thread) return;
    if (this.submission?.text !== cleaned) {
      this.submission = { text: cleaned, submissionId: Date.now().toString(36) + '-' + Math.random().toString(36).slice(2) };
    }
    this.loadToken = null;
    this.setData({ sending: true, loadingOlder: false, error: '' });
    try {
      const result = await sendDirectMessage(this.threadId, this.target, this.submission);
      this.threadId = result.threadId;
      this.submission = null;
      const messages = displayMessages([...this.data.messages, result.message]);
      this.setData({ messages, anchor: 'message-' + result.message.id, text: '', canSend: false });
      await this.refresh();
    } catch (error) {
      this.setData({ error: error.message || '发送失败，请重试' });
    } finally {
      this.setData({ sending: false });
    }
  },
});
