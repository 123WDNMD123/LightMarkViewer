/**
 * 页内搜索：高亮全部命中、显示命中数、上下跳转（首尾循环）。
 * 高亮只包裹文本节点，不改动元素结构，退出搜索时原样还原。
 */

import { debounce, prefersReducedMotion } from './util.js';

const MAX_HITS = 4000;
const SKIP_TAGS = new Set(['SCRIPT', 'STYLE', 'MARK', 'NOSCRIPT', 'TEXTAREA']);

/** 收集 root 下可搜索的文本节点。 */
function collectTextNodes(root) {
  const nodes = [];
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
    acceptNode(node) {
      if (!node.nodeValue || node.nodeValue.trim() === '') return NodeFilter.FILTER_REJECT;
      const parent = node.parentElement;
      if (!parent || SKIP_TAGS.has(parent.tagName)) return NodeFilter.FILTER_REJECT;
      return NodeFilter.FILTER_ACCEPT;
    },
  });
  let node = walker.nextNode();
  while (node) {
    nodes.push(node);
    node = walker.nextNode();
  }
  return nodes;
}

function escapeRegExp(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export function createSearch({ panelEl, inputEl, countEl, containerEl, getScrollEl }) {
  /** @type {HTMLElement[]} */
  let hits = [];
  let current = -1;
  let query = '';

  function clearHighlights() {
    const marks = containerEl.querySelectorAll('mark.search-hit');
    if (marks.length === 0) return;
    const parents = new Set();
    marks.forEach((mark) => {
      const parent = mark.parentNode;
      parents.add(parent);
      parent.replaceChild(document.createTextNode(mark.textContent || ''), mark);
    });
    parents.forEach((parent) => parent.normalize());
    hits = [];
    current = -1;
  }

  function highlight(term) {
    clearHighlights();
    if (!term) return 0;

    const pattern = new RegExp(escapeRegExp(term), 'gi');
    const nodes = collectTextNodes(containerEl);

    for (const node of nodes) {
      const text = node.nodeValue;
      pattern.lastIndex = 0;
      let cursor = 0;
      let match = pattern.exec(text);
      const fragment = document.createDocumentFragment();
      while (match) {
        if (hits.length >= MAX_HITS) break;
        if (match.index > cursor) fragment.append(text.slice(cursor, match.index));
        const mark = document.createElement('mark');
        mark.className = 'search-hit';
        mark.textContent = match[0];
        fragment.append(mark);
        hits.push(mark);
        cursor = match.index + match[0].length;
        if (match[0].length === 0) pattern.lastIndex += 1;
        match = pattern.exec(text);
      }
      if (hits.length >= MAX_HITS) break;
      if (cursor > 0) {
        if (cursor < text.length) fragment.append(text.slice(cursor));
        node.parentNode.replaceChild(fragment, node);
      }
    }
    return hits.length;
  }

  function updateCount() {
    if (!query) {
      countEl.textContent = '';
      return;
    }
    if (hits.length === 0) {
      countEl.textContent = '无匹配';
      return;
    }
    countEl.textContent = `${current + 1} / ${hits.length}`;
  }

  function focusHit(index, { smooth = true } = {}) {
    if (hits.length === 0) return;
    if (current >= 0 && hits[current]) hits[current].classList.remove('is-current');

    current = (index + hits.length) % hits.length;
    const mark = hits[current];
    mark.classList.add('is-current');

    const scrollEl = getScrollEl();
    const top = mark.getBoundingClientRect().top + scrollEl.scrollY - scrollEl.innerHeight * 0.35;
    const behavior = smooth && !prefersReducedMotion() ? 'smooth' : 'auto';
    scrollEl.scrollTo({ top: Math.max(0, top), behavior });
    updateCount();
  }

  function run(term) {
    query = term;
    const total = highlight(term);
    if (total > 0) {
      const scrollEl = getScrollEl();
      // 从当前视口位置往下找第一个命中，没有则回到第一个。
      const viewTop = scrollEl.scrollY;
      let start = hits.findIndex((mark) => mark.getBoundingClientRect().top + viewTop >= viewTop);
      if (start < 0) start = 0;
      focusHit(start, { smooth: false });
    } else {
      current = -1;
      updateCount();
    }
  }

  const runDebounced = debounce((term) => run(term), 120);

  return {
    isOpen: () => panelEl.classList.contains('is-open'),

    open() {
      panelEl.hidden = false;
      requestAnimationFrame(() => {
        panelEl.classList.add('is-open');
        inputEl.focus();
        inputEl.select();
      });
    },

    close() {
      if (!panelEl.classList.contains('is-open')) return;
      panelEl.classList.remove('is-open');
      inputEl.value = '';
      query = '';
      clearHighlights();
      updateCount();
      setTimeout(() => {
        if (!panelEl.classList.contains('is-open')) panelEl.hidden = true;
      }, 200);
    },

    /** 输入变化：立即重置计数，防抖后执行高亮（长文档不卡输入）。 */
    onInput() {
      const term = inputEl.value.trim();
      clearHighlights();
      query = term;
      updateCount();
      runDebounced(term);
    },

    next() {
      if (hits.length === 0) return;
      focusHit(current + 1);
    },

    prev() {
      if (hits.length === 0) return;
      focusHit(current - 1);
    },

    hasHits: () => hits.length > 0,
    count: () => hits.length,

    /** 文档切换后丢弃旧的命中状态。 */
    reset() {
      inputEl.value = '';
      query = '';
      clearHighlights();
      updateCount();
    },
  };
}
