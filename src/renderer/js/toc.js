/**
 * 目录：构建条目、点击跳转、随滚动高亮当前阅读位置。
 * 桌面端为左侧固定栏，窄于 768px 时改为抽屉（由 main.js 切换 body[data-toc]）。
 */

import { prefersReducedMotion, rafThrottle } from './util.js';

const TOP_OFFSET = 88;

export function createToc({ listEl, scrollEl }) {
  /** @type {Array<{id:string,level:number,el:HTMLElement,link:HTMLElement}>} */
  let items = [];
  let activeId = null;

  const update = rafThrottle(() => {
    if (items.length === 0) return;

    const viewTop = scrollEl.scrollY + TOP_OFFSET;
    let current = items[0];
    for (const item of items) {
      if (item.el.offsetTop <= viewTop) current = item;
      else break;
    }

    // 已滚到文档底部：最后一个标题视为当前项。
    const atBottom = scrollEl.innerHeight + scrollEl.scrollY >= scrollEl.scrollHeight - 4;
    if (atBottom) current = items[items.length - 1];

    setActive(current.id);
  });

  function setActive(id) {
    if (id === activeId) return;
    if (activeId) {
      const prev = items.find((item) => item.id === activeId);
      if (prev) prev.link.classList.remove('is-active');
    }
    activeId = id;
    const next = items.find((item) => item.id === id);
    if (!next) return;
    next.link.classList.add('is-active');
    next.link.setAttribute('aria-current', 'true');
    keepVisible(next.link);
  }

  function keepVisible(link) {
    const box = listEl.getBoundingClientRect();
    const rect = link.getBoundingClientRect();
    if (rect.top < box.top + 8) listEl.scrollTop -= box.top + 8 - rect.top;
    else if (rect.bottom > box.bottom - 8) listEl.scrollTop += rect.bottom - box.bottom + 8;
  }

  function build(headings) {
    listEl.replaceChildren();
    items = [];
    activeId = null;

    if (headings.length === 0) {
      const empty = document.createElement('p');
      empty.className = 'toc-empty';
      empty.textContent = '这份文档没有标题';
      listEl.append(empty);
      return;
    }

    const fragment = document.createDocumentFragment();
    headings.forEach((heading) => {
      const link = document.createElement('a');
      link.className = 'toc-link';
      link.href = `#${heading.id}`;
      link.dataset.level = String(heading.level);
      link.dataset.target = heading.id;
      link.textContent = heading.text;
      fragment.append(link);
      items.push({ id: heading.id, level: heading.level, el: heading.el, link });
    });
    listEl.append(fragment);
    update();
  }

  function scrollTo(id, { focusHeading = false } = {}) {
    const item = items.find((entry) => entry.id === id);
    if (!item) return;
    const behavior = prefersReducedMotion() ? 'auto' : 'smooth';
    scrollEl.scrollTo({ top: Math.max(0, item.el.offsetTop - TOP_OFFSET), behavior });
    if (focusHeading) {
      item.el.setAttribute('tabindex', '-1');
      item.el.focus({ preventScroll: true });
    }
    setActive(id);
  }

  function clear() {
    items = [];
    activeId = null;
    listEl.replaceChildren();
  }

  listEl.addEventListener('click', (event) => {
    const link = event.target.closest('.toc-link');
    if (!link) return;
    event.preventDefault();
    scrollTo(link.dataset.target);
  });

  function has(id) {
    return items.some((entry) => entry.id === id);
  }

  return { build, clear, update, scrollTo, has };
}
