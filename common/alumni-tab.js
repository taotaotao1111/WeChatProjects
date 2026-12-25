import { loadPendingContactCount, loadUnreadDirectCount } from '../services/alumni/data';

let pendingCount = 0;
let directUnreadCount = 0;
let directUpdatedAt = 0;
let directRefresh;

export function setDirectUnreadCount(page, count) {
  if (!Number.isInteger(count) || count < 0) return;
  directUnreadCount = count;
  directUpdatedAt = Date.now();
  directRefresh = null;
  const current = typeof getCurrentPages === 'function' ? getCurrentPages().slice(-1)[0] : page;
  (page.getTabBar?.() || current?.getTabBar?.())?.setData({ directUnreadCount });
}

export async function refreshDirectUnread(page) {
  if (Date.now() - directUpdatedAt < 15000) return directUnreadCount;
  const request = directRefresh || (directRefresh = Promise.resolve().then(() => loadUnreadDirectCount()));
  try {
    const count = await request;
    if (directRefresh === request) setDirectUnreadCount(page, count);
  } catch {
    if (directRefresh === request) directRefresh = null;
  }
  return directUnreadCount;
}

let lastUpdatedAt = 0;
let pendingRefresh;
const refreshIntervalMs = 60000;

export function setPendingContactCount(page, count) {
  pendingCount = count;
  lastUpdatedAt = Date.now();
  pendingRefresh = null;
  page.getTabBar?.()?.setData({ pendingContactCount: count });
}

export async function selectAlumniTab(page, refreshCount = true) {
  if (typeof page.getTabBar !== 'function') return;
  const tabBar = page.getTabBar();
  if (!tabBar) return;
  tabBar.setData({ selectedRoute: page.route, pendingContactCount: pendingCount, directUnreadCount });
  refreshDirectUnread(page);
  if (!refreshCount || Date.now() - lastUpdatedAt < refreshIntervalMs) return;

  const request = pendingRefresh || (pendingRefresh = Promise.resolve().then(loadPendingContactCount));
  try {
    const count = await request;
    if (pendingRefresh === request) setPendingContactCount(page, count);
    const pages = getCurrentPages();
    if (pages[pages.length - 1] === page) tabBar.setData({ pendingContactCount: pendingCount });
  } catch {
    // Keep the last known count if the connection is temporarily unavailable.
    if (pendingRefresh === request) pendingRefresh = null;
  }
}

export function openOutgoingRequests() {
  const app = getApp();
  app.globalData.messagesTab = 'outgoing';
  wx.switchTab({
    url: '/pages/messages/index',
    fail: () => { app.globalData.messagesTab = ''; },
  });
}
