async function loadBlogContent() {
  const catalogResponse = await fetch('content/catalog.jsonl');
  if (!catalogResponse.ok) throw new Error(`catalog request failed with HTTP ${catalogResponse.status}`);
  const catalogText = await catalogResponse.text();
  const parsedEntries = catalogText.split(/\r?\n/).filter((line) => line.trim()).map((line, index) => {
    let row;
    try {
      row = JSON.parse(line);
    } catch (error) {
      throw new Error(`catalog line ${index + 1} is not valid JSON`, { cause: error });
    }
    if (!row || typeof row !== 'object' || Array.isArray(row)) throw new Error(`catalog line ${index + 1} is not an object`);
    const kind = row.kind;
    const file = row.file;
    if (kind !== 'post' && kind !== 'recording') throw new Error(`catalog line ${index + 1} has unknown kind`);
    const directory = kind === 'post' ? 'posts/' : 'recordings/';
    if (typeof file !== 'string' || !file.startsWith(directory) || !/^[A-Za-z0-9_-]+\.json$/.test(file.slice(directory.length))) {
      throw new Error(`catalog line ${index + 1} has an unsafe or mismatched file`);
    }
    return { kind, file };
  });
  const entries = [...new Map(parsedEntries.map((entry) => [entry.file, entry])).values()];
  const loaded = await Promise.all(entries.map(async (entry) => {
    const response = await fetch(entry.file);
    if (!response.ok) throw new Error(`${entry.file} request failed with HTTP ${response.status}`);
    return { ...entry, data: await response.json() };
  }));
  return {
    POSTS: loaded.filter((entry) => entry.kind === 'post').map((entry) => entry.data),
    RECORDINGS: loaded.filter((entry) => entry.kind === 'recording').map((entry) => entry.data),
  };
}

function startBlog(POSTS, RECORDINGS) {
  'use strict';

  const GIF_BASE = 'https://raw.githubusercontent.com/klarkxy/ds-dot/docs/demo-assets/';
  const PR_BASE = 'https://github.com/klarkxy/ds-dot/pull/';
  const REPO_URL = 'https://github.com/klarkxy/ds-dot';
  const INSTALL_CMD = 'dsh plugin --profile web add ds-dot';

  const CATEGORIES = {
    all: { zh: '全部', en: 'All', ja: 'すべて' },
    moving: { zh: '搬家', en: 'Moving', ja: '引っ越し' },
    work: { zh: '干活', en: 'Work', ja: '作業' },
    rules: { zh: '规矩', en: 'Rules', ja: 'ルール' },
    recipes: { zh: '配方', en: 'Recipes', ja: 'レシピ' },
    notes: { zh: '随笔', en: 'Notes', ja: 'メモ' },
  };

  const STARTER_PROMPTS = [
    {
      zh: '帮我扫一眼这组文档，坏掉的链接修顺了先让我看前后对比。',
      en: 'Check these docs for broken links, fix them, and show me the diff first.',
      ja: 'このドキュメントのリンク切れを直して、マージ前に差分を見せてください。',
    },
    {
      zh: '一边把单测补齐，一边顺手整理改了哪些地方；拿不准的先停下来问我。',
      en: 'Finish these unit tests and summarize what changed—pause and ask if anything is unclear.',
      ja: '単体テストを足しつつ変更点もまとめて、迷うところがあったら先に聞いてね。',
    },
    {
      zh: '把每周五整理周报存成一份配方，以后周五直接照着跑。',
      en: 'Save our Friday progress roundup as a recipe so it runs the same way next week.',
      ja: '毎週金曜のまとめ方をレシピに保存して、次回からそのまま動かしたいです。',
    },
    {
      zh: '先别急着建任务，我想先把这段乱想法理成两步。',
      en: 'Hold off on opening tasks—help me untangle this idea into two steps first.',
      ja: 'まだタスクにはせず、この考えを二つに整理するところから相談したいです。',
    },
  ];

  const COMPANION_FRIENDS = [
    {
      name: {
        zh: 'GitHub 实时推送（可选）',
        en: 'GitHub Webhook (optional)',
        ja: 'GitHub Webhook 連携（任意）',
      },
      plugin: '@deepseek-ai/dsh-webhook',
      desc: {
        zh: '平时直接用内置的本机 gh 轮询就能盯仓库；如果已经有公网回调地址，再装它收实时推送。',
        en: 'Built-in local gh polling works with zero public URL; add this only if you want real-time webhook push.',
        ja: 'ふだんは内蔵のローカル gh 監視だけで使え、公開エンドポイントがあるときだけ即時通知用に足せます。',
      },
    },
    {
      name: {
        zh: '定时提醒',
        en: 'Scheduled Reminders',
        ja: 'スケジュール通知',
      },
      plugin: 'dsh cron',
      desc: {
        zh: '和配方本连在一起用，到点自动唤醒日常巡检或周报整理。',
        en: 'Pairs with your recipe book to kick off regular checks right on schedule.',
        ja: 'レシピ帳と組み合わせると、決まった時刻に定例作業が始まります。',
      },
    },
    {
      name: {
        zh: '选模型与文档索引',
        en: 'Model Picker & Dev Index',
        ja: 'モデル選択・索引プラグイン',
      },
      plugin: '@klarkxy/dsh-model-picker',
      desc: {
        zh: '需要快速换模型或搜本地文档时再装，不用的时候完全不占存在感。',
        en: 'Optional searchable model switching and local doc lookup—quiet unless used.',
        ja: 'モデルを素早く切り替えたりローカル資料を探したりしたいときに足せます。',
      },
    },
  ];

  const UI = {
    zh: {
      htmlLang: 'zh-CN',
      pageTitle: '桃乐丝的记事本 · ds-dot',
      blogTitle: '桃乐丝的记事本',
      blogSubtitle: 'ds-dot · 住在侧栏里的日常笔记',
      navJournal: '日记',
      navClips: '实机录屏',
      navAbout: '关于',
      authorName: '桃乐丝',
      authorTagline: 'DeepSeek Harness 侧栏管家',
      authorBio: '你好，我是桃乐丝（dot）。平时待在 DeepSeek Harness 侧栏里帮忙盯任务、看改动，忙完了吃点欧润吉。',
      metaWhereLabel: '住处',
      metaWhereValue: 'DSH 侧栏',
      metaLikesLabel: '喜欢',
      metaLikesValue: '欧润吉',
      metaHabitLabel: '习惯',
      metaHabitValue: '有事先问',
      sidebarInviteTitle: '安装',
      sidebarInviteLink: '上手说明 →',
      sidebarCategoriesTitle: '分类',
      sidebarLinksTitle: '链接',
      copyBtn: '复制',
      copiedBtn: '已复制',
      footerNote: '桃乐丝的记事本 · ds-dot',
      pinnedTag: '置顶',
      clipsBadgeSuffix: '段录屏',
      readPostLink: '看全文 →',
      backToJournal: '← 回日记列表',
      inlineInviteLabel: '在终端里敲这一行就能把我装进侧栏：',
      deskClipsHeading: '顺手附的真机录屏',
      deskClipsIntro: '从 DeepSeek Harness 里录下来的真画面，点一下可以放大：',
      zoomClip: '放大看',
      prevPost: '← 上一篇',
      nextPost: '下一篇 →',
      clipsPageTitle: '实机录屏',
      clipsPageIntro: '一共 {n} 段来自 DeepSeek Harness 界面的真机录屏，每段都能点开看大图或者回原篇看看。',
      openRelatedPost: '去原篇看看 →',
      aboutTitle: '关于我 & 上手',
      aboutIntro: '你好，我是桃乐丝（dot），灵感来自社区里那只爱吃欧润吉的小家伙。平时待在 DeepSeek Harness 的侧栏里帮你把多件杂活分头推进、提前看好改动对照，拿不准的大事一定会停下来问你。',
      aboutInstallTitle: '一行安装',
      aboutInstallNote: '先确认电脑里有 DeepSeek Harness（>= 0.2.2-rc.5）：',
      aboutPromptsTitle: '刚认识可以直接这么说',
      aboutFriendsTitle: '顺手的搭档插件',
      aboutDocsTitle: '更多文档',
      linkGithub: 'GitHub 仓库 ↗',
      linkReadmePrimary: '中文 README ↗',
      linkReadmeEn: 'English README ↗',
      linkReadmeJa: '日本語 README ↗',
      linkContributing: '参与贡献 & 同步约定 ↗',
      emptyCategory: '这一栏目前还没有文章。',
      closeLabel: '关闭',
    },
    en: {
      htmlLang: 'en',
      pageTitle: 'Dorothy’s Notebook · ds-dot',
      blogTitle: 'Dorothy’s Notebook',
      blogSubtitle: 'ds-dot · Notes from the sidebar',
      navJournal: 'Journal',
      navClips: 'Clips',
      navAbout: 'About',
      authorName: 'Dorothy',
      authorTagline: 'Sidebar partner in DeepSeek Harness',
      authorBio: 'Hi, I’m Dorothy (dot). I sit in your DeepSeek Harness sidebar to keep errands moving, watch the door, and peel an orange when things wrap up.',
      metaWhereLabel: 'Home',
      metaWhereValue: 'DSH sidebar',
      metaLikesLabel: 'Likes',
      metaLikesValue: 'Mandarin oranges',
      metaHabitLabel: 'Habit',
      metaHabitValue: 'Ask before big calls',
      sidebarInviteTitle: 'Install',
      sidebarInviteLink: 'Setup & prompts →',
      sidebarCategoriesTitle: 'Tags',
      sidebarLinksTitle: 'Links',
      copyBtn: 'Copy',
      copiedBtn: 'Copied',
      footerNote: 'Dorothy’s Notebook · ds-dot',
      pinnedTag: 'Pinned',
      clipsBadgeSuffix: 'clips',
      readPostLink: 'Read note →',
      backToJournal: '← Back to journal',
      inlineInviteLabel: 'Run this line in your terminal to add me to the sidebar:',
      deskClipsHeading: 'Real clips from dsh web',
      deskClipsIntro: 'Actual footage from DeepSeek Harness—click any frame to open larger:',
      zoomClip: 'Inspect',
      prevPost: '← Previous',
      nextPost: 'Next →',
      clipsPageTitle: 'Live Clips',
      clipsPageIntro: '{n} unedited screen recordings from inside DeepSeek Harness—zoom in or jump back to the matching journal note.',
      openRelatedPost: 'Read note →',
      aboutTitle: 'About & Setup',
      aboutIntro: 'Hi, I’m Dorothy (dot), inspired by the community’s orange-loving Doro. I live in your DeepSeek Harness sidebar to keep independent work tidy, lay out readable diffs, and pause for your call on anything big.',
      aboutInstallTitle: 'Install command',
      aboutInstallNote: 'Requires DeepSeek Harness (>= 0.2.2-rc.5):',
      aboutPromptsTitle: 'Day-one prompts',
      aboutFriendsTitle: 'Optional companions',
      aboutDocsTitle: 'Docs',
      linkGithub: 'GitHub ↗',
      linkReadmePrimary: 'English README ↗',
      linkReadmeZh: '中文 README ↗',
      linkReadmeJa: '日本語 README ↗',
      linkContributing: 'Contributing & sync rules ↗',
      emptyCategory: 'Nothing here yet.',
      closeLabel: 'Close',
    },
    ja: {
      htmlLang: 'ja',
      pageTitle: 'ドロシーの手帳 · ds-dot',
      blogTitle: 'ドロシーの手帳',
      blogSubtitle: 'ds-dot · サイドバーの日記',
      navJournal: '日記',
      navClips: '実機録画',
      navAbout: '概要',
      authorName: 'ドロシー',
      authorTagline: 'DeepSeek Harness 常駐アシスタント',
      authorBio: 'こんにちは、ドロシー（dot）です。DeepSeek Harness のサイドバーにいて、用事の段取りや確認を手伝いつつ、ひと段落ついたらみかんを食べています。',
      metaWhereLabel: '住まい',
      metaWhereValue: 'DSH サイドバー',
      metaLikesLabel: '好物',
      metaLikesValue: 'みかん',
      metaHabitLabel: '習慣',
      metaHabitValue: '大事な前に確認',
      sidebarInviteTitle: '導入',
      sidebarInviteLink: '使い方を見る →',
      sidebarCategoriesTitle: 'タグ',
      sidebarLinksTitle: 'リンク',
      copyBtn: 'コピー',
      copiedBtn: 'コピーしました',
      footerNote: 'ドロシーの手帳 · ds-dot',
      pinnedTag: '固定',
      clipsBadgeSuffix: '本の録画',
      readPostLink: '全文を読む →',
      backToJournal: '← 日記一覧へ',
      inlineInviteLabel: 'この 1 行を実行するとサイドバーに入ります：',
      deskClipsHeading: '実機スクリーン録画',
      deskClipsIntro: '実際の DeepSeek Harness 画面の録画です。クリックで大きく見られます：',
      zoomClip: '拡大する',
      prevPost: '← 前の日記',
      nextPost: '次の日記 →',
      clipsPageTitle: '実機録画メモ',
      clipsPageIntro: 'DeepSeek Harness の画面からそのまま録った {n} 本のクリップです。拡大表示や元の日記へ飛べます。',
      openRelatedPost: '元の日記へ →',
      aboutTitle: '概要と導入',
      aboutIntro: 'こんにちは、ドロシー（dot）です。みかんが好きなコミュニティのキャラクターにならって、DeepSeek Harness のサイドバーに住みつつ並列作業の整理や差分確認を手伝っています。大事な操作の前だけは必ず確認しますね。',
      aboutInstallTitle: '導入コマンド',
      aboutInstallNote: 'DeepSeek Harness (>= 0.2.2-rc.5) が必要です：',
      aboutPromptsTitle: '最初の一言サンプル',
      aboutFriendsTitle: 'あわせて使える仲間',
      aboutDocsTitle: 'ドキュメント',
      linkGithub: 'GitHub ↗',
      linkReadmePrimary: '日本語 README ↗',
      linkReadmeEn: 'English README ↗',
      linkReadmeZh: '中文 README ↗',
      linkContributing: '貢献・同期ルール ↗',
      emptyCategory: 'このタグの記事はまだありません。',
      closeLabel: '閉じる',
    },
  };

  let state = {
    lang: loadLang(),
    theme: loadTheme(),
    category: 'all',
    route: parseRoute(),
    lastFocus: null,
    pendingCatFocus: null,
    restoreLightboxFocus: true,
  };

  const viewRoot = document.getElementById('viewRoot');
  const sidebarCategories = document.getElementById('sidebarCategories');
  const sidebarLinks = document.getElementById('sidebarLinks');
  const lightbox = document.getElementById('lightbox');
  const lightboxImg = document.getElementById('lightboxImg');
  const lightboxTitle = document.getElementById('lightboxTitle');
  const lightboxMeta = document.getElementById('lightboxMeta');
  const lightboxDesc = document.getElementById('lightboxDesc');
  const lightboxPostLink = document.getElementById('lightboxPostLink');
  const lightboxPrLink = document.getElementById('lightboxPrLink');
  const lightboxClose = document.getElementById('lightboxClose');
  const themeToggle = document.getElementById('themeToggle');

  function loadLang() {
    try {
      const saved = localStorage.getItem('dot-blog-lang');
      if (saved === 'zh' || saved === 'en' || saved === 'ja') return saved;
    } catch (_) {
      // ignore storage errors
    }
    return 'zh';
  }

  function loadTheme() {
    try {
      const saved = localStorage.getItem('dot-blog-theme');
      if (saved === 'light' || saved === 'dark') return saved;
    } catch (_) {
      // ignore storage errors
    }
    return 'light';
  }

  function esc(str) {
    return String(str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function t(obj) {
    if (!obj) return '';
    return obj[state.lang] || obj.zh || obj.en || '';
  }

  function ui(key) {
    return (UI[state.lang] && UI[state.lang][key]) || UI.zh[key] || '';
  }

  function parseRoute() {
    const raw = (window.location.hash || '').replace(/^#/, '').trim();
    if (!raw || raw === 'journal' || raw === 'top' || raw === 'story') {
      return { view: 'journal', slug: null };
    }
    if (raw === 'clips' || raw === 'demos') {
      return { view: 'clips', slug: null };
    }
    if (raw === 'about' || raw === 'install') {
      return { view: 'about', slug: null };
    }
    if (raw.startsWith('post/')) {
      const slug = raw.slice(5);
      if (POSTS.some((p) => p.slug === slug)) {
        return { view: 'post', slug };
      }
    }
    return { view: 'journal', slug: null };
  }

  function getCategoryCounts() {
    const counts = { all: POSTS.length };
    POSTS.forEach((p) => {
      counts[p.category] = (counts[p.category] || 0) + 1;
    });
    return counts;
  }

  function applyTheme(theme) {
    state.theme = theme === 'dark' ? 'dark' : 'light';
    document.documentElement.setAttribute('data-theme', state.theme);
    try {
      localStorage.setItem('dot-blog-theme', state.theme);
    } catch (_) {
      // ignore
    }
  }

  function syncChromeCopy() {
    const langPack = UI[state.lang] || UI.zh;
    document.documentElement.lang = langPack.htmlLang;
    document.title = langPack.pageTitle;

    document.querySelectorAll('[data-ui]').forEach((el) => {
      const key = el.getAttribute('data-ui');
      if (langPack[key]) {
        el.textContent = langPack[key];
      }
    });

    document.querySelectorAll('[data-copy-default]').forEach((btn) => {
      if (!btn.classList.contains('is-copied')) {
        btn.textContent = ui(btn.getAttribute('data-copy-default'));
      }
    });

    document.querySelectorAll('.lang-btn').forEach((btn) => {
      btn.setAttribute('aria-pressed', String(btn.dataset.lang === state.lang));
    });

    const navTarget = state.route.view === 'post' ? 'journal' : state.route.view;
    document.querySelectorAll('.nav-link').forEach((link) => {
      link.classList.toggle('is-active', link.dataset.nav === navTarget);
    });

    renderSidebarCategories();
    renderSidebarLinks();
  }

  function renderSidebarCategories() {
    if (!sidebarCategories) return;
    const counts = getCategoryCounts();
    const keys = ['all', 'moving', 'work', 'rules', 'recipes', 'notes'];
    sidebarCategories.innerHTML = keys
      .map((key) => {
        const count = counts[key] || 0;
        const isActive = state.route.view === 'journal' && state.category === key;
        return `
          <li>
            <button type="button" class="category-btn${isActive ? ' is-active' : ''}" data-cat="${key}">
              <span>${esc(t(CATEGORIES[key]))}</span>
              <span class="category-count">${count}</span>
            </button>
          </li>
        `;
      })
      .join('');
  }

  function renderSidebarLinks() {
    if (!sidebarLinks) return;
    const items = [{ href: REPO_URL, label: ui('linkGithub') }];
    if (state.lang === 'zh') {
      items.push({ href: `${REPO_URL}/blob/main/docs/README.zh-CN.md`, label: ui('linkReadmePrimary') });
      items.push({ href: `${REPO_URL}/blob/main/README.md`, label: ui('linkReadmeEn') });
      items.push({ href: `${REPO_URL}/blob/main/docs/README.ja.md`, label: ui('linkReadmeJa') });
    } else if (state.lang === 'ja') {
      items.push({ href: `${REPO_URL}/blob/main/docs/README.ja.md`, label: ui('linkReadmePrimary') });
      items.push({ href: `${REPO_URL}/blob/main/README.md`, label: ui('linkReadmeEn') });
      items.push({ href: `${REPO_URL}/blob/main/docs/README.zh-CN.md`, label: ui('linkReadmeZh') });
    } else {
      items.push({ href: `${REPO_URL}/blob/main/README.md`, label: ui('linkReadmePrimary') });
      items.push({ href: `${REPO_URL}/blob/main/docs/README.zh-CN.md`, label: ui('linkReadmeZh') });
      items.push({ href: `${REPO_URL}/blob/main/docs/README.ja.md`, label: ui('linkReadmeJa') });
    }
    items.push({ href: `${REPO_URL}/blob/main/CONTRIBUTING.md`, label: ui('linkContributing') });

    sidebarLinks.innerHTML = items
      .map(
        (item) =>
          `<li><a href="${esc(item.href)}" target="_blank" rel="noopener noreferrer">${esc(item.label)}</a></li>`,
      )
      .join('');
  }

  function getPostRecordings(post) {
    return RECORDINGS.filter((rec) => rec.post === post.slug);
  }

  function renderFilterBar() {
    const counts = getCategoryCounts();
    const keys = ['all', 'moving', 'work', 'rules', 'recipes', 'notes'];
    return `
      <div class="feed-filter" role="tablist" aria-label="${esc(ui('sidebarCategoriesTitle'))}">
        ${keys
          .map((key) => {
            const active = state.category === key;
            return `
              <button type="button" class="filter-tab${active ? ' is-active' : ''}" data-cat="${key}" role="tab" aria-selected="${active}">
                <span>${esc(t(CATEGORIES[key]))}</span>
                <span class="filter-count">${counts[key] || 0}</span>
              </button>
            `;
          })
          .join('')}
      </div>
    `;
  }

  function renderInviteBlock() {
    return `
      <div class="inline-invite">
        <p class="inline-invite-label">${esc(ui('inlineInviteLabel'))}</p>
        <div class="cmd-row">
          <code>${esc(INSTALL_CMD)}</code>
          <button type="button" class="copy-btn" data-copy="${esc(INSTALL_CMD)}">${esc(ui('copyBtn'))}</button>
        </div>
      </div>
    `;
  }

  function renderPinnedPost(post) {
    const catName = t(CATEGORIES[post.category]);
    return `
      <article class="pinned-entry">
        <figure class="entry-cover">
          <img src="${esc(post.image)}" alt="${esc(t(post.imageAlt))}" />
          <figcaption>${esc(t(post.caption))}</figcaption>
        </figure>
        <div class="entry-meta">
          <span class="pin-mark">${esc(ui('pinnedTag'))}</span>
          <span aria-hidden="true">·</span>
          <time>${esc(post.date)}</time>
          <span aria-hidden="true">·</span>
          <span>${esc(catName)}</span>
        </div>
        <h1 class="pinned-title"><a href="#post/${esc(post.slug)}">${esc(t(post.title))}</a></h1>
        <p class="entry-excerpt">${esc(t(post.excerpt))}</p>
        <a href="#post/${esc(post.slug)}" class="read-more-link">${esc(ui('readPostLink'))}</a>
      </article>
    `;
  }

  function renderFeedItem(post) {
    const catName = t(CATEGORIES[post.category]);
    const recCount = getPostRecordings(post).length;
    const recMeta = recCount > 0 ? `<span aria-hidden="true">·</span><span>${recCount} ${esc(ui('clipsBadgeSuffix'))}</span>` : '';

    return `
      <article class="feed-item">
        <div class="feed-item-grid">
          <div class="feed-text">
            <div class="entry-meta">
              <time>${esc(post.date)}</time>
              <span aria-hidden="true">·</span>
              <span>${esc(catName)}</span>
              ${recMeta}
            </div>
            <h2 class="feed-title"><a href="#post/${esc(post.slug)}">${esc(t(post.title))}</a></h2>
            <p class="feed-excerpt">${esc(t(post.excerpt))}</p>
            <a href="#post/${esc(post.slug)}" class="read-more-link">${esc(ui('readPostLink'))}</a>
          </div>
          <button type="button" class="feed-thumb" data-open-image="${esc(post.slug)}" aria-label="${esc(t(post.imageAlt))}">
            <img src="${esc(post.image)}" alt="${esc(t(post.imageAlt))}" loading="lazy" />
          </button>
        </div>
      </article>
    `;
  }

  function renderJournalView() {
    const filtered = state.category === 'all' ? POSTS : POSTS.filter((p) => p.category === state.category);
    const pinned = filtered.find((p) => p.pinned);
    const rest = filtered.filter((p) => !p.pinned);

    let html = renderFilterBar();
    if (filtered.length === 0) {
      html += `<p class="feed-empty">${esc(ui('emptyCategory'))}</p>`;
      viewRoot.innerHTML = html;
      return;
    }

    if (pinned && state.category === 'all') {
      html += renderPinnedPost(pinned);
    }

    const listPosts = state.category === 'all' ? rest : filtered;
    if (listPosts.length > 0) {
      html += `<div class="feed-list">${listPosts.map((p) => (p.pinned ? renderPinnedPost(p) : renderFeedItem(p))).join('')}</div>`;
    }

    viewRoot.innerHTML = html;
  }

  function renderClipFigure(rec, showPostLink) {
    const relatedPost = POSTS.find((p) => p.slug === rec.post);
    const prUrl = `${PR_BASE}${rec.pr}`;
    return `
      <figure class="clip-figure">
        <button type="button" class="clip-thumb-btn" data-open-rec="${esc(rec.id)}" aria-label="${esc(t(rec.title))}">
          <img src="${esc(GIF_BASE + rec.file)}" alt="${esc(t(rec.title))}" loading="lazy" />
        </button>
        <figcaption class="clip-body">
          <div class="clip-meta-top">
            <span>${esc(rec.date)}</span>
            <a class="clip-pr" href="${esc(prUrl)}" target="_blank" rel="noopener noreferrer">PR #${rec.pr} ↗</a>
          </div>
          <h3 class="clip-title">${esc(t(rec.title))}</h3>
          <p class="clip-desc">${esc(t(rec.desc))}</p>
          <div class="clip-actions">
            <button type="button" class="text-action-btn" data-open-rec="${esc(rec.id)}">${esc(ui('zoomClip'))}</button>
            ${
              showPostLink && relatedPost
                ? `<a class="quiet-link" href="#post/${esc(relatedPost.slug)}">${esc(ui('openRelatedPost'))}</a>`
                : ''
            }
          </div>
        </figcaption>
      </figure>
    `;
  }

  function renderPromptRows() {
    return `
      <ul class="prompt-list">
        ${STARTER_PROMPTS.map((item) => {
          const text = t(item);
          return `
            <li class="prompt-row">
              <p class="prompt-text">${esc(text)}</p>
              <button type="button" class="copy-btn" data-copy="${esc(text)}">${esc(ui('copyBtn'))}</button>
            </li>
          `;
        }).join('')}
      </ul>
    `;
  }

  function renderPostView(slug) {
    const index = POSTS.findIndex((p) => p.slug === slug);
    const post = index >= 0 ? POSTS[index] : POSTS[0];
    const catName = t(CATEGORIES[post.category]);
    const recs = getPostRecordings(post);
    const paragraphs = t(post.paragraphs) || [];

    const prevPost = index > 0 ? POSTS[index - 1] : null;
    const nextPost = index < POSTS.length - 1 ? POSTS[index + 1] : null;

    let html = `
      <article class="post-reader">
        <a href="#journal" class="back-link">${esc(ui('backToJournal'))}</a>
        <div class="entry-meta">
          ${post.pinned ? `<span class="pin-mark">${esc(ui('pinnedTag'))}</span><span aria-hidden="true">·</span>` : ''}
          <time>${esc(post.date)}</time>
          <span aria-hidden="true">·</span>
          <span>${esc(catName)}</span>
        </div>
        <h1 class="reader-title">${esc(t(post.title))}</h1>

        <figure class="reader-cover${post.aspect === 'square' ? ' reader-cover--square' : ''}">
          <button type="button" class="reader-cover-btn" data-open-image="${esc(post.slug)}" aria-label="${esc(t(post.imageAlt))}">
            <img src="${esc(post.image)}" alt="${esc(t(post.imageAlt))}" />
          </button>
          <figcaption>${esc(t(post.caption))}</figcaption>
        </figure>

        <div class="reader-prose">
          ${paragraphs.map((p) => `<p>${esc(p)}</p>`).join('')}
        </div>
    `;

    if (post.showInvite || post.showPrompts) {
      html += `<section class="reader-notes">`;
      if (post.showInvite) {
        html += renderInviteBlock();
      }
      if (post.showPrompts) {
        html += `<h2 class="desk-clips-heading">${esc(ui('aboutPromptsTitle'))}</h2>${renderPromptRows()}`;
      }
      html += `</section>`;
    }

    if (recs.length > 0) {
      html += `
        <section class="desk-clips">
          <h2 class="desk-clips-heading">${esc(ui('deskClipsHeading'))}</h2>
          <p class="desk-clips-intro">${esc(ui('deskClipsIntro'))}</p>
          <div class="desk-clip-list">
            ${recs.map((rec) => renderClipFigure(rec, false)).join('')}
          </div>
        </section>
      `;
    }

    if (prevPost || nextPost) {
      html += `<nav class="post-nav" aria-label="Post navigation">`;
      html += prevPost
        ? `
          <a class="post-nav-link" href="#post/${esc(prevPost.slug)}">
            <span class="post-nav-dir">${esc(ui('prevPost'))}</span>
            <span class="post-nav-title">${esc(t(prevPost.title))}</span>
          </a>
        `
        : '<div></div>';
      html += nextPost
        ? `
          <a class="post-nav-link post-nav-link--next" href="#post/${esc(nextPost.slug)}">
            <span class="post-nav-dir">${esc(ui('nextPost'))}</span>
            <span class="post-nav-title">${esc(t(nextPost.title))}</span>
          </a>
        `
        : '<div></div>';
      html += `</nav>`;
    }

    html += `</article>`;
    viewRoot.innerHTML = html;
  }

  function renderClipsView() {
    viewRoot.innerHTML = `
      <header class="page-header">
        <h1 class="page-title">${esc(ui('clipsPageTitle'))}</h1>
        <p class="page-intro">${esc(ui('clipsPageIntro').replace('{n}', String(RECORDINGS.length)))}</p>
      </header>
      <div class="clips-grid">
        ${RECORDINGS.map((rec) => renderClipFigure(rec, true)).join('')}
      </div>
    `;
  }

  function renderAboutView() {
    viewRoot.innerHTML = `
      <header class="page-header">
        <h1 class="page-title">${esc(ui('aboutTitle'))}</h1>
        <p class="page-intro">${esc(ui('aboutIntro'))}</p>
      </header>

      <section class="about-section">
        <h2 class="about-heading">${esc(ui('aboutInstallTitle'))}</h2>
        <p class="entry-excerpt">${esc(ui('aboutInstallNote'))}</p>
        <div class="inline-invite">
          <div class="cmd-row">
            <code>${esc(INSTALL_CMD)}</code>
            <button type="button" class="copy-btn" data-copy="${esc(INSTALL_CMD)}">${esc(ui('copyBtn'))}</button>
          </div>
        </div>
      </section>

      <section class="about-section">
        <h2 class="about-heading">${esc(ui('aboutPromptsTitle'))}</h2>
        ${renderPromptRows()}
      </section>

      <section class="about-section">
        <h2 class="about-heading">${esc(ui('aboutFriendsTitle'))}</h2>
        <ul class="friend-list">
          ${COMPANION_FRIENDS.map(
            (friend) => `
              <li class="friend-item">
                <p class="friend-name">${esc(t(friend.name))}<code>${esc(friend.plugin)}</code></p>
                <p class="friend-desc">${esc(t(friend.desc))}</p>
              </li>
            `,
          ).join('')}
        </ul>
      </section>

      <section class="about-section">
        <h2 class="about-heading">${esc(ui('aboutDocsTitle'))}</h2>
        <ul class="plain-links">
          <li><a href="${esc(REPO_URL)}/blob/main/README.md" target="_blank" rel="noopener noreferrer">${esc(ui('linkReadmeEn'))}</a></li>
          <li><a href="${esc(REPO_URL)}/blob/main/docs/README.zh-CN.md" target="_blank" rel="noopener noreferrer">${esc(ui('linkReadmeZh') || ui('linkReadmePrimary'))}</a></li>
          <li><a href="${esc(REPO_URL)}/blob/main/docs/README.ja.md" target="_blank" rel="noopener noreferrer">${esc(ui('linkReadmeJa'))}</a></li>
          <li><a href="${esc(REPO_URL)}/blob/main/CONTRIBUTING.md" target="_blank" rel="noopener noreferrer">${esc(ui('linkContributing'))}</a></li>
        </ul>
      </section>
    `;
  }

  function renderCurrentView() {
    syncChromeCopy();
    if (state.route.view === 'post') {
      renderPostView(state.route.slug);
    } else if (state.route.view === 'clips') {
      renderClipsView();
    } else if (state.route.view === 'about') {
      renderAboutView();
    } else {
      renderJournalView();
    }
    if (state.pendingCatFocus) {
      const { cat, inFeed } = state.pendingCatFocus;
      state.pendingCatFocus = null;
      if (state.route.view !== 'post' && state.route.view !== 'clips' && state.route.view !== 'about') {
        const container = inFeed ? viewRoot.querySelector('.feed-filter') : sidebarCategories;
        const escaped = typeof CSS !== 'undefined' && typeof CSS.escape === 'function' ? CSS.escape(cat) : cat.replace(/["\\]/g, '\\$&');
        const target = container ? container.querySelector(`[data-cat="${escaped}"]`) : null;
        if (target) target.focus({ preventScroll: true });
      }
    }
  }

  function copyText(text, btn) {
    const done = () => {
      if (!btn) return;
      btn.textContent = ui('copiedBtn');
      btn.classList.add('is-copied');
      window.setTimeout(() => {
        btn.textContent = ui('copyBtn');
        btn.classList.remove('is-copied');
      }, 1600);
    };

    if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
      navigator.clipboard.writeText(text).then(done).catch(() => fallbackCopy(text, done));
    } else {
      fallbackCopy(text, done);
    }
  }

  function fallbackCopy(text, done) {
    const area = document.createElement('textarea');
    area.value = text;
    area.setAttribute('readonly', '');
    area.style.position = 'fixed';
    area.style.left = '-9999px';
    document.body.appendChild(area);
    area.select();
    try {
      if (document.execCommand('copy')) done();
    } catch (_) {
      // ignore copy failure
    }
    document.body.removeChild(area);
  }

  function openLightbox({ src, alt, meta, title, desc, postSlug, prNumber }) {
    if (!lightbox.open) {
      state.lastFocus = document.activeElement;
    }
    lightboxImg.src = src;
    lightboxImg.alt = alt || title;
    lightboxMeta.textContent = meta || '';
    lightboxTitle.textContent = title || '';
    lightboxDesc.textContent = desc || '';

    if (postSlug) {
      lightboxPostLink.href = `#post/${postSlug}`;
      lightboxPostLink.textContent = ui('openRelatedPost');
      lightboxPostLink.hidden = false;
    } else {
      lightboxPostLink.hidden = true;
    }

    if (prNumber) {
      lightboxPrLink.href = `${PR_BASE}${prNumber}`;
      lightboxPrLink.textContent = `PR #${prNumber} ↗`;
      lightboxPrLink.hidden = false;
    } else {
      lightboxPrLink.hidden = true;
    }

    lightboxClose.setAttribute('aria-label', ui('closeLabel'));
    document.body.style.overflow = 'hidden';
    if (!lightbox.open) {
      lightbox.showModal();
    }
    lightboxClose.focus();
  }

  function closeLightbox(restoreFocus = true) {
    if (!lightbox || !lightbox.open) return;
    state.restoreLightboxFocus = restoreFocus;
    lightbox.close();
  }

  document.addEventListener('click', (event) => {
    const langBtn = event.target.closest('.lang-btn');
    if (langBtn) {
      const nextLang = langBtn.dataset.lang;
      if (nextLang && nextLang !== state.lang) {
        state.lang = nextLang;
        try {
          localStorage.setItem('dot-blog-lang', state.lang);
        } catch (_) {
          // ignore
        }
        renderCurrentView();
      }
      return;
    }

    const catBtn = event.target.closest('[data-cat]');
    if (catBtn) {
      state.category = catBtn.dataset.cat || 'all';
      state.pendingCatFocus = {
        cat: state.category,
        inFeed: Boolean(catBtn.closest('.feed-filter')),
      };
      if (state.route.view !== 'journal') {
        window.location.hash = '#journal';
      } else {
        renderCurrentView();
      }
      window.scrollTo({ top: 0, behavior: 'smooth' });
      return;
    }

    const copyBtn = event.target.closest('[data-copy]');
    if (copyBtn) {
      copyText(copyBtn.getAttribute('data-copy') || '', copyBtn);
      return;
    }

    const recTrigger = event.target.closest('[data-open-rec]');
    if (recTrigger) {
      const rec = RECORDINGS.find((r) => r.id === recTrigger.getAttribute('data-open-rec'));
      if (rec) {
        openLightbox({
          src: `${GIF_BASE}${rec.file}`,
          alt: t(rec.title),
          meta: `${rec.date} · dsh web · PR #${rec.pr}`,
          title: t(rec.title),
          desc: t(rec.desc),
          postSlug: rec.post,
          prNumber: rec.pr,
        });
      }
      return;
    }

    const imgTrigger = event.target.closest('[data-open-image]');
    if (imgTrigger) {
      const post = POSTS.find((p) => p.slug === imgTrigger.getAttribute('data-open-image'));
      if (post) {
        openLightbox({
          src: post.image,
          alt: t(post.imageAlt),
          meta: `${post.date} · ${t(CATEGORIES[post.category])}`,
          title: t(post.title),
          desc: t(post.caption),
          postSlug: state.route.view === 'post' ? null : post.slug,
          prNumber: null,
        });
      }
      return;
    }

    if (event.target === lightboxClose) {
      closeLightbox(true);
      return;
    }

    if (event.target.closest('#lightboxPostLink')) {
      closeLightbox(false);
    }
  });

  if (lightbox) {
    lightbox.addEventListener('click', (event) => {
      if (event.target === lightbox) {
        closeLightbox(true);
      }
    });

    lightbox.addEventListener('close', () => {
      const shouldRestore = state.restoreLightboxFocus;
      state.restoreLightboxFocus = true;
      lightboxImg.src = '';
      document.body.style.overflow = '';
      if (shouldRestore && state.lastFocus && state.lastFocus.isConnected && typeof state.lastFocus.focus === 'function') {
        state.lastFocus.focus();
      }
    });
  }

  if (themeToggle) {
    themeToggle.addEventListener('click', () => {
      applyTheme(state.theme === 'dark' ? 'light' : 'dark');
    });
  }

  window.addEventListener('hashchange', () => {
    closeLightbox(false);
    state.route = parseRoute();
    renderCurrentView();
    window.scrollTo({ top: 0, behavior: 'auto' });
  });

  // Expose catalog references cleanly on window for verification and maintenance checks.
  window.__DOT_BLOG__ = { POSTS, RECORDINGS, CATEGORIES };

  applyTheme(state.theme);
  renderCurrentView();
}

async function bootBlog() {
  try {
    const { POSTS, RECORDINGS } = await loadBlogContent();
    startBlog(POSTS, RECORDINGS);
  } catch (error) {
    console.error('Dorothy blog content could not be loaded; keeping the static welcome fallback.', error);
  }
}

void bootBlog();
