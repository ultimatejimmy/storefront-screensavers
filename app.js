document.addEventListener('DOMContentLoaded', () => {
  let catalogData = [];

  // Nav tab switching
  const navLinks = document.querySelectorAll('.nav-link');
  const sections = document.querySelectorAll('.section');

  navLinks.forEach(link => {
    link.addEventListener('click', (e) => {
      e.preventDefault();
      const targetId = link.getAttribute('data-target');

      navLinks.forEach(l => l.classList.remove('active'));
      sections.forEach(s => s.classList.remove('active'));

      link.classList.add('active');
      document.getElementById(targetId).classList.add('active');
    });
  });

  // Coming back from the submission confirmation page: remember this browser so
  // the same email can submit again without another confirmation.
  const trustMatch = /^#submit-trust=([0-9a-f]{64}\.\d+\.[0-9a-f]{64})$/.exec(window.location.hash);
  if (trustMatch) {
    try { localStorage.setItem('sfSubmitTrust', trustMatch[1]); } catch (_) {}
    history.replaceState(null, '', window.location.pathname + window.location.search + '#submit');
  }

  // Deep link: #submit opens the Submit tab (used by the plugin's QR code)
  if (window.location.hash === '#submit') {
    const submitLink = document.querySelector('.nav-link[data-target="submit-section"]');
    if (submitLink) submitLink.click();
  }

  // Theme Switching & Browser Preference Follower
  const themeToggleBtn = document.getElementById('theme-toggle-btn');
  const themeToggleIcon = document.getElementById('theme-toggle-icon');

  const sunIconSvg = `<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="5"></circle><line x1="12" y1="1" x2="12" y2="3"></line><line x1="12" y1="21" x2="12" y2="23"></line><line x1="4.22" y1="4.22" x2="5.64" y2="5.64"></line><line x1="18.36" y1="18.36" x2="19.78" y2="19.78"></line><line x1="1" y1="12" x2="3" y2="12"></line><line x1="21" y1="12" x2="23" y2="12"></line><line x1="4.22" y1="19.78" x2="5.64" y2="18.36"></line><line x1="18.36" y1="5.64" x2="19.78" y2="4.22"></line></svg>`;
  const moonIconSvg = `<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z"></path></svg>`;

  function getSystemTheme() {
    return window.matchMedia && window.matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark';
  }

  function updateThemeToggleUI(theme) {
    if (!themeToggleBtn || !themeToggleIcon) return;
    if (theme === 'light') {
      themeToggleIcon.innerHTML = moonIconSvg;
      themeToggleBtn.setAttribute('title', 'Switch to dark theme');
      themeToggleBtn.setAttribute('aria-label', 'Switch to dark theme');
    } else {
      themeToggleIcon.innerHTML = sunIconSvg;
      themeToggleBtn.setAttribute('title', 'Switch to light theme');
      themeToggleBtn.setAttribute('aria-label', 'Switch to light theme');
    }
  }

  function applyTheme(theme, save = false) {
    document.documentElement.setAttribute('data-theme', theme);
    if (save) {
      try {
        localStorage.setItem('theme', theme);
      } catch (e) {}
    }
    updateThemeToggleUI(theme);
  }

  // Determine initial theme
  let activeTheme = null;
  try {
    activeTheme = localStorage.getItem('theme');
  } catch (e) {}
  if (!activeTheme) {
    activeTheme = getSystemTheme();
  }
  applyTheme(activeTheme, false);

  if (themeToggleBtn) {
    themeToggleBtn.addEventListener('click', () => {
      const currentTheme = document.documentElement.getAttribute('data-theme') || 'dark';
      const newTheme = currentTheme === 'light' ? 'dark' : 'light';
      applyTheme(newTheme, true);
    });
  }

  // React dynamically to system preference changes if user hasn't explicitly set an override
  if (window.matchMedia) {
    const colorSchemeQuery = window.matchMedia('(prefers-color-scheme: dark)');
    const handleSystemThemeChange = (e) => {
      let saved = null;
      try {
        saved = localStorage.getItem('theme');
      } catch (err) {}
      if (!saved) {
        applyTheme(e.matches ? 'dark' : 'light', false);
      }
    };
    if (colorSchemeQuery.addEventListener) {
      colorSchemeQuery.addEventListener('change', handleSystemThemeChange);
    } else if (colorSchemeQuery.addListener) {
      colorSchemeQuery.addListener(handleSystemThemeChange);
    }
  }

  const RATINGS_API_URL = 'https://storefront-vote.ultimatejimmy.workers.dev';
  let liveRatings = {};
  const RATINGS_CACHE_KEY = 'storefront_ratings_cache';
  const RATINGS_CACHE_TS_KEY = 'storefront_ratings_cache_ts';

  function loadCachedRatings() {
    try {
      const cached = localStorage.getItem(RATINGS_CACHE_KEY);
      if (cached) {
        const parsed = JSON.parse(cached);
        if (parsed && typeof parsed === 'object' && Object.keys(parsed).length > 0) {
          liveRatings = parsed;
          return true;
        }
      }
    } catch (e) {
      console.warn('Could not read cached ratings', e);
    }
    return false;
  }

  function saveCachedRatings(data) {
    try {
      if (data && typeof data === 'object' && Object.keys(data).length > 0) {
        localStorage.setItem(RATINGS_CACHE_KEY, JSON.stringify(data));
        localStorage.setItem(RATINGS_CACHE_TS_KEY, String(Date.now()));
      }
    } catch (e) {
      console.warn('Could not save cached ratings', e);
    }
  }

  function applyRatingsToCatalog(ratings) {
    if (!Array.isArray(catalogData) || !ratings) return;
    catalogData.forEach(item => {
      const r = ratings[item.id] || (item.id && ratings[item.id.toLowerCase()]);
      if (r) {
        if (r.up !== undefined || r.down !== undefined) {
          item.likes = Math.max(0, (r.up || 0) - (r.down || 0));
        }
        if (r.wilson !== undefined) item.wilson = r.wilson;
        if (r.downloads !== undefined && r.downloads > 0) {
          item.downloads = r.downloads;
        }
      }
    });
    applyFilters();
  }

  const BASE_IMAGE_URL = 'https://raw.githubusercontent.com/ultimatejimmy/storefront-screensavers/main/images';

  // Fetch catalog & sync live ratings from Cloudflare worker
  fetch(`screensavers.json?t=${Date.now()}`)
    .then(res => res.json())
    .then(data => {
      // Items on the kill-switch list (blocked.json) stay in the source file but are never shown
      catalogData = data.filter(item => !item.blocked).map((item, idx) => {
        const ext = item.ext || (item.fullUrl && item.fullUrl.endsWith('.png') ? 'png' : 'jpg');
        return {
          ...item,
          _originalIndex: idx,
          fullUrl: item.fullUrl || `${BASE_IMAGE_URL}/${item.id}.${ext}`,
          thumbnailUrl: item.thumbnailUrl || `${BASE_IMAGE_URL}/thumbnails/${item.id}.${ext}`,
          pluginThumbnailUrl: item.pluginThumbnailUrl || `${BASE_IMAGE_URL}/thumbnails/plugin/${item.id}.${ext}`,
        };
      });
      if (loadCachedRatings()) {
        applyRatingsToCatalog(liveRatings);
      } else {
        applyFilters();
      }
      fetchLiveRatings();
      fetchCollections();
    })
    .catch(err => console.error("Failed loading catalog", err));

  async function fetchLiveRatings() {
    try {
      const res = await fetch(`${RATINGS_API_URL}/ratings`);
      if (res.ok) {
        const fresh = await res.json();
        if (fresh && typeof fresh === 'object' && Object.keys(fresh).length > 0) {
          liveRatings = fresh;
          saveCachedRatings(fresh);
          applyRatingsToCatalog(liveRatings);
        }
      } else {
        if (Object.keys(liveRatings).length === 0 && loadCachedRatings()) {
          applyRatingsToCatalog(liveRatings);
        }
      }
    } catch (e) {
      console.warn('Could not fetch live ratings from worker:', e);
      if (Object.keys(liveRatings).length === 0 && loadCachedRatings()) {
        applyRatingsToCatalog(liveRatings);
      }
    }
  }

  async function trackWebDownload(itemId) {
    try {
      await fetch(`${RATINGS_API_URL}/download`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Accept': 'application/json' },
        body: JSON.stringify({ repo_id: itemId, item_kind: 'screensaver' })
      });
    } catch (e) {
      console.warn('Could not track download:', e);
    }
  }

  let currentOverlayMode = localStorage.getItem('overlayMode') || 'checkerboard';

  function getItemLikes(item) {
    const r = liveRatings[item.id] || (item.id && liveRatings[item.id.toLowerCase()]);
    if (r && (r.up !== undefined || r.down !== undefined)) {
      return Math.max(0, (r.up || 0) - (r.down || 0));
    }
    return item.likes || 0;
  }

  function getItemDownloads(item) {
    const r = liveRatings[item.id] || (item.id && liveRatings[item.id.toLowerCase()]);
    if (r && r.downloads !== undefined && r.downloads > 0) {
      return r.downloads;
    }
    return item.downloads || 0;
  }

  function extractAuthorFromUrl(str) {
    if (!str) return { name: '', url: '' };
    const trimmed = str.trim();
    if (trimmed.startsWith('http://') || trimmed.startsWith('https://')) {
      const cleanUrl = trimmed.replace(/\/+$/, '');
      const match = cleanUrl.match(/\/(?:artist|user|u|profile)\/([^/?#]+)/i);
      let name = '';
      if (match) {
        name = decodeURIComponent(match[1]);
      } else {
        const parts = cleanUrl.split('/').filter(p => p && !p.endsWith(':'));
        name = parts.length > 0 ? decodeURIComponent(parts[parts.length - 1]) : cleanUrl;
      }
      return { name, url: trimmed };
    }
    return { name: trimmed, url: '' };
  }

  function formatAuthorDisplay(author, authorUrl) {
    if (!author) return 'Community';
    let cleanName = author.trim();
    let url = (authorUrl && authorUrl.trim()) || '';

    // If author itself is a URL
    if (cleanName.startsWith('http://') || cleanName.startsWith('https://')) {
      const parsed = extractAuthorFromUrl(cleanName);
      cleanName = parsed.name;
      if (!url) url = parsed.url;
    }

    if (url) {
      return `<a href="${url}" target="_blank" rel="noopener noreferrer" style="color: inherit; text-decoration: underline;">${cleanName}</a>`;
    }
    return cleanName;
  }

  function renderGallery(items) {
    const grid = document.getElementById('wallpaper-grid');
    grid.innerHTML = '';

    if (items.length === 0) {
      grid.innerHTML = '<p style="color: var(--text-muted); grid-column: 1/-1; text-align: center;">No screensavers found.</p>';
      return;
    }

    items.forEach(item => {
      const card = document.createElement('div');
      card.className = 'card';
      card.id = `item-${item.id}`;

      const authorDisplay = formatAuthorDisplay(item.author, item.authorUrl);

      let attributionHtml = '';
      if (item.license || item.sourceUrl) {
        const licText = item.license || 'Open Access';
        const licLink = item.sourceUrl || item.licenseUrl || '#';
        attributionHtml = `
          <div class="card-attribution">
            <a href="${licLink}" target="_blank" class="license-tag">${licText}</a>
            ${item.attribution ? `<span style="font-size: 0.7rem; color: var(--text-muted);">${item.attribution}</span>` : ''}
          </div>
        `;
      }

      // Tags HTML
      let tagsHtml = '';
      if (Array.isArray(item.tags) && item.tags.length > 0) {
        const topTags = item.tags.slice(0, 3);
        const moreCount = item.tags.length - 3;
        tagsHtml = `
          <div class="card-tags">
            ${topTags.map(tag => `<button type="button" class="card-tag-chip" data-tag="${tag}" title="Search #${tag}">#${tag}</button>`).join('')}
            ${moreCount > 0 ? `<span class="card-tags-more" title="${item.tags.slice(3).join(', ')}">+${moreCount}</span>` : ''}
          </div>
        `;
      }

      // Check if item is an explicit Transparent (e.g. ReaderBackdrop or Transparent category)
      const isTransparent = (
        (typeof item.category === 'string' && item.category.toLowerCase().includes('transparent')) ||
        (Array.isArray(item.category) && item.category.some(c => String(c).toLowerCase().includes('transparent'))) ||
        (item.id && typeof item.id === 'string' && item.id.startsWith('rb-'))
      );

      const wrapClass = 'card-image-wrap' + (isTransparent ? ' transparent-bg' : '') + (isTransparent && currentOverlayMode === 'booktext' ? ' book-text-mode' : '');

      const likesCount = getItemLikes(item);
      const downloadsCount = getItemDownloads(item);
      const isFeatured = !!(item.featured === 1 || item.featured === true);

      card.innerHTML = `
        <div class="${wrapClass}">
          ${isFeatured ? '<span class="card-badge-featured">⭐ Featured</span>' : ''}
          <img class="card-img" src="${item.thumbnailUrl}" alt="${item.title}" loading="lazy">
          <div class="card-overlay">
            <span class="card-overlay-badge">by ${authorDisplay}</span>
          </div>
        </div>
        <div class="card-body">
          <h3 class="card-title">${item.title}</h3>
          <div class="card-meta">
            <span class="card-category-badge">🏷️ ${Array.isArray(item.category) ? item.category.join(', ') : item.category}</span>
            <div class="card-stats">
              <span class="stat-item rating-stat" title="${likesCount} thumbs up in KOReader">
                <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M14 9V5a3 3 0 0 0-3-3l-4 9v11h11.28a2 2 0 0 0 2-1.7l1.38-9a2 2 0 0 0-2-2.3zM7 22H4a2 2 0 0 1-2-2v-7a2 2 0 0 1 2-2h3"></path></svg>
                <span class="like-count">${likesCount}</span>
              </span>
              <span class="stat-item download-stat" title="${downloadsCount} downloads">
                <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"></path><polyline points="7 10 12 15 17 10"></polyline><line x1="12" y1="15" x2="12" y2="3"></line></svg>
                <span class="download-count">${downloadsCount}</span>
              </span>
            </div>
          </div>
          ${tagsHtml}
          ${attributionHtml}
          <div class="card-footer">
            <a href="${item.fullUrl}" target="_blank" download class="btn-primary card-download-btn" data-id="${item.id}">
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"></path><polyline points="7 10 12 15 17 10"></polyline><line x1="12" y1="15" x2="12" y2="3"></line></svg>
              <span>Download</span>
            </a>
            <button type="button" class="btn-copy-link" title="Copy direct link to wallpaper" data-id="${item.id}">🔗</button>
            <button type="button" class="btn-suggest-change" title="Suggest Change/Report DMCA Takedown" data-id="${item.id}">✏️</button>
          </div>
        </div>
      `;

      // Tag chip click to filter
      const chipBtns = card.querySelectorAll('.card-tag-chip');
      chipBtns.forEach(chip => {
        chip.addEventListener('click', (e) => {
          e.stopPropagation();
          const tag = chip.getAttribute('data-tag');
          if (searchInput) {
            searchInput.value = tag;
            applyFilters();
            searchInput.scrollIntoView({ behavior: 'smooth', block: 'center' });
          }
        });
      });

      // Copy direct link button
      const copyBtn = card.querySelector('.btn-copy-link');
      if (copyBtn) {
        copyBtn.addEventListener('click', (e) => {
          e.stopPropagation();
          const permalink = `${window.location.origin}${window.location.pathname}#item-${item.id}`;
          navigator.clipboard.writeText(permalink).then(() => {
            copyBtn.classList.add('copied');
            copyBtn.textContent = '✓';
            showToast(`Copied direct link for "${item.title}"!`);
            window.history.replaceState(null, '', `#item-${item.id}`);
            setTimeout(() => {
              copyBtn.classList.remove('copied');
              copyBtn.textContent = '🔗';
            }, 2000);
          }).catch(() => {
            prompt('Copy direct link:', permalink);
          });
        });
      }

      // Download button click tracking
      const downloadBtn = card.querySelector('.card-download-btn');
      if (downloadBtn) {
        downloadBtn.addEventListener('click', () => {
          const key = item.id;
          if (!liveRatings[key]) liveRatings[key] = { up: 0, down: 0, wilson: 0, downloads: 0 };
          liveRatings[key].downloads = (liveRatings[key].downloads || 0) + 1;
          const dlSpan = card.querySelector('.download-count');
          if (dlSpan) {
            dlSpan.textContent = getItemDownloads(item);
          }
          trackWebDownload(item.id);
        });
      }

      const btnSuggest = card.querySelector('.btn-suggest-change');
      if (btnSuggest) {
        btnSuggest.addEventListener('click', () => openSuggestDrawer(item));
      }

      grid.appendChild(card);
    });

    scrollToCardFromHash();
  }

  // Transparent Preview Mode Toggle Listener
  const overlayToggleBtns = document.querySelectorAll('#overlay-mode-toggle .mode-btn');
  if (overlayToggleBtns.length > 0) {
    // Set initial active state based on localStorage
    overlayToggleBtns.forEach(btn => {
      if (btn.getAttribute('data-mode') === currentOverlayMode) {
        btn.classList.add('active');
      } else {
        btn.classList.remove('active');
      }
    });

    overlayToggleBtns.forEach(btn => {
      btn.addEventListener('click', () => {
        const mode = btn.getAttribute('data-mode');
        if (mode === currentOverlayMode) return;

        currentOverlayMode = mode;
        localStorage.setItem('overlayMode', mode);

        overlayToggleBtns.forEach(b => b.classList.remove('active'));
        btn.classList.add('active');

        // Apply class to all current transparent wraps
        const transparentWraps = document.querySelectorAll('.card-image-wrap.transparent-bg');
        transparentWraps.forEach(wrap => {
          if (currentOverlayMode === 'booktext') {
            wrap.classList.add('book-text-mode');
          } else {
            wrap.classList.remove('book-text-mode');
          }
        });
      });
    });
  }

  // Helper to check if item matches selected categories
  function itemMatchesCategories(item, activeCats) {
    if (!activeCats || activeCats.length === 0 || activeCats.includes('all')) return true;
    let itemCats = [];
    if (Array.isArray(item.category)) {
      itemCats = item.category.map(c => String(c).toLowerCase());
    } else if (typeof item.category === 'string') {
      itemCats = item.category.split(',').map(c => c.trim().toLowerCase());
    }

    return activeCats.some(ac => {
      const acNorm = ac.toLowerCase();
      if (acNorm.includes('transparent')) {
        return itemCats.some(ic => ic.includes('transparent'));
      }
      return itemCats.includes(acNorm);
    });
  }

  function getActiveFilterCategories() {
    const activeBtns = document.querySelectorAll('.category-tags .tag-btn.active');
    const cats = Array.from(activeBtns).map(b => b.getAttribute('data-category').toLowerCase());
    return cats;
  }

  function applyFilters() {
    const activeCats = getActiveFilterCategories();
    const q = (searchInput ? searchInput.value : '').trim().toLowerCase();
    const sortSelect = document.getElementById('sort-select');
    const sortBy = sortSelect ? sortSelect.value : 'featured';

    let filtered = catalogData.filter(item => {
      const matchCat = itemMatchesCategories(item, activeCats);
      const matchSearch = !q || (
        (item.title && item.title.toLowerCase().includes(q)) ||
        (item.author && item.author.toLowerCase().includes(q)) ||
        (item.category && String(item.category).toLowerCase().includes(q)) ||
        (Array.isArray(item.tags) && item.tags.some(t => String(t).toLowerCase().includes(q)))
      );
      return matchCat && matchSearch;
    });

    let colItemOrder = null;
    if (activeCollectionId) {
      const col = collectionsData.find(c => c.id === activeCollectionId);
      const colItems = col ? (col.items || col.ids) : null;
      if (col && Array.isArray(colItems)) {
        colItemOrder = {};
        colItems.forEach((id, idx) => { colItemOrder[id] = idx; });
        filtered = filtered.filter(item => colItemOrder[item.id] !== undefined);
      }
    }

    if (sortBy === 'featured') {
      if (colItemOrder) {
        filtered.sort((a, b) => {
          const oa = colItemOrder[a.id] !== undefined ? colItemOrder[a.id] : 999;
          const ob = colItemOrder[b.id] !== undefined ? colItemOrder[b.id] : 999;
          if (oa !== ob) return oa - ob;
          return (a._originalIndex || 0) - (b._originalIndex || 0);
        });
      } else {
        filtered.sort((a, b) => {
          const aFeat = (a.featured === 1 || a.featured === true) ? 1 : 0;
          const bFeat = (b.featured === 1 || b.featured === true) ? 1 : 0;
          if (aFeat !== bFeat) return bFeat - aFeat;
          if (aFeat && bFeat) {
            const pDiff = (b.featuredPriority || 0) - (a.featuredPriority || 0);
            if (pDiff !== 0) return pDiff;
            if (a.dateAdded && b.dateAdded) return new Date(b.dateAdded) - new Date(a.dateAdded);
          }
          const diff = getItemDownloads(b) - getItemDownloads(a);
          if (diff !== 0) return diff;
          const likeDiff = getItemLikes(b) - getItemLikes(a);
          if (likeDiff !== 0) return likeDiff;
          return (a.title || '').localeCompare(b.title || '');
        });
      }
    } else if (sortBy === 'newest') {
      filtered.sort((a, b) => {
        if (a.dateAdded && b.dateAdded) return new Date(b.dateAdded) - new Date(a.dateAdded);
        return (b._originalIndex || 0) - (a._originalIndex || 0);
      });
    } else if (sortBy === 'likes') {
      filtered.sort((a, b) => {
        const diff = getItemLikes(b) - getItemLikes(a);
        if (diff !== 0) return diff;
        const dlDiff = getItemDownloads(b) - getItemDownloads(a);
        if (dlDiff !== 0) return dlDiff;
        return (a.title || '').localeCompare(b.title || '');
      });
    } else if (sortBy === 'oldest') {
      filtered.sort((a, b) => {
        if (a.dateAdded && b.dateAdded) return new Date(a.dateAdded) - new Date(b.dateAdded);
        return (a._originalIndex || 0) - (b._originalIndex || 0);
      });
    } else if (sortBy === 'author-asc') {
      filtered.sort((a, b) => (a.author || '').localeCompare(b.author || ''));
    } else if (sortBy === 'downloads') {
      filtered.sort((a, b) => {
        const diff = getItemDownloads(b) - getItemDownloads(a);
        if (diff !== 0) return diff;
        const likeDiff = getItemLikes(b) - getItemLikes(a);
        if (likeDiff !== 0) return likeDiff;
        return (a.title || '').localeCompare(b.title || '');
      });
    } else {
      // Default: Featured First
      filtered.sort((a, b) => {
        const aFeat = (a.featured === 1 || a.featured === true) ? 1 : 0;
        const bFeat = (b.featured === 1 || b.featured === true) ? 1 : 0;
        if (aFeat !== bFeat) return bFeat - aFeat;
        const diff = getItemDownloads(b) - getItemDownloads(a);
        if (diff !== 0) return diff;
        const likeDiff = getItemLikes(b) - getItemLikes(a);
        if (likeDiff !== 0) return likeDiff;
        return (a.title || '').localeCompare(b.title || '');
      });
    }

    renderGallery(filtered);
  }

  // ---- Curated Collections Shelf ----
  let collectionsData = [];
  let activeCollectionId = null;

  const collectionsShelf = document.getElementById('collections-shelf');
  const collectionsShelfTrack = document.getElementById('collections-shelf-track');
  const activeCollectionBanner = document.getElementById('active-collection-banner');
  const activeCollectionTitle = document.getElementById('active-collection-title');
  const activeCollectionDesc = document.getElementById('active-collection-desc');
  const btnClearCollection = document.getElementById('btn-clear-collection');
  const shelfPrevBtn = document.getElementById('shelf-prev-btn');
  const shelfNextBtn = document.getElementById('shelf-next-btn');

  if (shelfPrevBtn && collectionsShelfTrack) {
    shelfPrevBtn.addEventListener('click', () => {
      collectionsShelfTrack.scrollBy({ left: -340, behavior: 'smooth' });
    });
  }
  if (shelfNextBtn && collectionsShelfTrack) {
    shelfNextBtn.addEventListener('click', () => {
      collectionsShelfTrack.scrollBy({ left: 340, behavior: 'smooth' });
    });
  }

  if (btnClearCollection) {
    btnClearCollection.addEventListener('click', () => {
      selectCollection(null);
    });
  }

  function fetchCollections() {
    fetch(`collections.lite.json?t=${Date.now()}`)
      .then(res => {
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        return res.json();
      })
      .catch(() => {
        return fetch(`collections.json?t=${Date.now()}`).then(r => r.json());
      })
      .then(cols => {
        let list = Array.isArray(cols) ? cols : (cols && cols.collections ? cols.collections : []);
        collectionsData = list.map(c => ({
          ...c,
          items: c.items || c.ids || [],
          description: c.description || c.desc || ''
        }));
        renderCollectionsShelf();

        const params = new URLSearchParams(window.location.search);
        const colParam = params.get('collection');
        if (colParam) {
          selectCollection(colParam, false);
        }
      })
      .catch(err => {
        console.warn('Could not load collections:', err);
      });
  }

  function renderCollectionsShelf() {
    if (!collectionsShelf || !collectionsShelfTrack) return;
    if (!collectionsData || collectionsData.length === 0) {
      collectionsShelf.style.display = 'none';
      return;
    }

    collectionsShelf.style.display = '';
    collectionsShelfTrack.innerHTML = '';

    collectionsData.forEach(col => {
      const card = document.createElement('div');
      card.className = `collection-shelf-card${activeCollectionId === col.id ? ' active' : ''}`;
      card.setAttribute('data-id', col.id);
      card.setAttribute('role', 'button');
      card.setAttribute('tabindex', '0');

      const count = Array.isArray(col.items) ? col.items.length : 0;
      const countLabel = count === 1 ? '1 item' : `${count} items`;
      const curatorLabel = col.curator ? `@${col.curator.replace(/^@/, '')}` : '';

      const coverUrl = `images/collections/${encodeURIComponent(col.id)}.jpg${col.coverHash ? `?t=${encodeURIComponent(col.coverHash)}` : ''}`;
      const thumbFallback = `images/collections/thumbnails/${encodeURIComponent(col.id)}.jpg`;

      card.innerHTML = `
        <img class="collection-shelf-thumb" src="${coverUrl}" alt="${col.title || 'Collection'}" loading="lazy" onerror="if(!this.dataset.fallback){this.dataset.fallback='1';this.src='${thumbFallback}';}else{this.src='data:image/svg+xml;charset=utf-8,%3Csvg xmlns=\\'http://www.w3.org/2000/svg\\' width=\\'180\\' height=\\'240\\' fill=\\'%23161c2d\\'%3E%3Ctext x=\\'50%25\\' y=\\'50%25\\' dominant-baseline=\\'middle\\' text-anchor=\\'middle\\' fill=\\'%239ca3af\\' font-size=\\'12\\'%3ENo Cover%3C/text%3E%3C/svg%3E';}">
        <div class="collection-shelf-meta">
          <div class="collection-shelf-card-title" title="${col.title || ''}">${col.title || 'Untitled'}</div>
          <div class="collection-shelf-card-sub">
            <span>${countLabel}</span>
            <span>${curatorLabel}</span>
          </div>
        </div>
      `;

      card.addEventListener('click', () => {
        if (activeCollectionId === col.id) {
          selectCollection(null);
        } else {
          selectCollection(col.id);
        }
      });
      card.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          card.click();
        }
      });

      collectionsShelfTrack.appendChild(card);
    });
  }

  function selectCollection(colId, updateUrl = true) {
    activeCollectionId = colId;

    const cards = document.querySelectorAll('.collection-shelf-card');
    cards.forEach(c => {
      if (c.getAttribute('data-id') === colId) {
        c.classList.add('active');
        c.scrollIntoView({ behavior: 'smooth', block: 'nearest', inline: 'center' });
      } else {
        c.classList.remove('active');
      }
    });

    const col = collectionsData.find(c => c.id === colId);
    if (col && activeCollectionBanner && activeCollectionTitle && activeCollectionDesc) {
      activeCollectionTitle.textContent = col.title || 'Collection';
      activeCollectionDesc.textContent = col.description || (col.curator ? `Curated by ${col.curator}` : 'Curated set of wallpapers');
      activeCollectionBanner.style.display = 'flex';
      activeCollectionBanner.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    } else if (activeCollectionBanner) {
      activeCollectionBanner.style.display = 'none';
    }

    if (updateUrl) {
      const url = new URL(window.location.href);
      if (colId) {
        url.searchParams.set('collection', colId);
      } else {
        url.searchParams.delete('collection');
      }
      window.history.replaceState({}, '', url.toString());
    }

    applyFilters();
  }

  window.addEventListener('popstate', () => {
    const params = new URLSearchParams(window.location.search);
    const colParam = params.get('collection');
    if (colParam !== activeCollectionId) {
      selectCollection(colParam, false);
    }
  });

  // Gallery Multi-Select Filter Buttons
  const tagBtns = document.querySelectorAll('.category-tags .tag-btn');
  const allTagBtn = document.querySelector('.category-tags .tag-btn[data-category="all"]');

  tagBtns.forEach(btn => {
    btn.addEventListener('click', () => {
      const cat = btn.getAttribute('data-category');

      if (cat === 'all') {
        tagBtns.forEach(b => b.classList.remove('active'));
        btn.classList.add('active');
        if (activeCollectionId) {
          selectCollection(null);
          return;
        }
      } else {
        if (allTagBtn) allTagBtn.classList.remove('active');
        btn.classList.toggle('active');

        // If no categories active, revert back to All
        const anyActive = document.querySelectorAll('.category-tags .tag-btn.active[data-category]:not([data-category="all"])');
        if (anyActive.length === 0 && allTagBtn) {
          allTagBtn.classList.add('active');
        }
      }

      applyFilters();
    });
  });

  // Search filter
  const searchInput = document.getElementById('search-input');
  if (searchInput) {
    searchInput.addEventListener('input', () => {
      applyFilters();
    });
  }

  // Sort dropdown listener
  const sortSelect = document.getElementById('sort-select');
  if (sortSelect) {
    sortSelect.addEventListener('change', () => {
      applyFilters();
    });
  }

  // Form Multi-Select Category Pills Handler
  const catPills = document.querySelectorAll('#form-category-pills .cat-pill');
  const subCategoryInput = document.getElementById('sub-category');
  if (catPills && subCategoryInput) {
    catPills.forEach(pill => {
      pill.addEventListener('click', (e) => {
        e.preventDefault();
        pill.classList.toggle('active');

        const activePills = document.querySelectorAll('#form-category-pills .cat-pill.active');
        if (activePills.length === 0) {
          pill.classList.add('active'); // ensure at least one category stays selected
        }

        const selectedVals = Array.from(document.querySelectorAll('#form-category-pills .cat-pill.active'))
          .map(p => p.getAttribute('data-value'));
        subCategoryInput.value = selectedVals.join(', ');
      });
    });
  }

  // Submission Form & File Upload Dropzone
  const btnModeFile = document.getElementById('btn-mode-file');
  const btnModeUrl = document.getElementById('btn-mode-url');
  const dropzoneBox = document.getElementById('dropzone-box');
  const urlBox = document.getElementById('url-box');
  const subFile = document.getElementById('sub-file');
  const subUrl = document.getElementById('sub-url');
  const dropzonePrompt = document.getElementById('dropzone-prompt');
  const dropzonePreview = document.getElementById('dropzone-preview');
  const previewImg = document.getElementById('preview-img');
  const previewFilename = document.getElementById('preview-filename');
  const previewSpecs = document.getElementById('preview-specs');
  const btnRemoveFile = document.getElementById('btn-remove-file');
  const submitForm = document.getElementById('submit-form');
  const btnSubmitIssue = document.getElementById('btn-submit-issue');

  let selectedFile = null;
  let selectedFileMeta = null;
  let currentMode = 'file'; // 'file' or 'url'
  let singleUrlDebounce = null;
  let singleUrlImgObj = null;
  let singleUrlIsCorsClean = false;

  if (btnModeFile && btnModeUrl) {
    btnModeFile.addEventListener('click', () => {
      currentMode = 'file';
      btnModeFile.classList.add('active');
      btnModeUrl.classList.remove('active');
      dropzoneBox.style.display = 'block';
      urlBox.style.display = 'none';
      if (subUrl) subUrl.required = false;
      if (selectedFile && cropImageObj) {
        if (cropperContainer) cropperContainer.style.display = 'block';
        drawCropper();
      } else {
        if (cropperContainer) cropperContainer.style.display = 'none';
      }
    });

    btnModeUrl.addEventListener('click', () => {
      currentMode = 'url';
      btnModeUrl.classList.add('active');
      btnModeFile.classList.remove('active');
      dropzoneBox.style.display = 'none';
      urlBox.style.display = 'block';
      if (subUrl) subUrl.required = true;
      if (singleUrlImgObj) {
        initCropper(singleUrlImgObj);
        if (cropperContainer) cropperContainer.style.display = 'block';
      } else {
        if (cropperContainer) cropperContainer.style.display = 'none';
      }
    });
  }

  // Live single URL loading & interactive crop preview
  if (subUrl) {
    subUrl.addEventListener('input', () => {
      clearTimeout(singleUrlDebounce);
      const url = subUrl.value.trim();
      if (!url || !url.startsWith('http')) {
        singleUrlImgObj = null;
        if (currentMode === 'url' && cropperContainer) cropperContainer.style.display = 'none';
        return;
      }
      singleUrlDebounce = setTimeout(() => {
        if (currentMode !== 'url') return;
        if (cropperContainer) {
          cropperContainer.style.display = 'block';
          drawCanvasLoading(cropperCanvas);
        }
        loadDirectImageUrl(url, (img, isCorsClean) => {
          if (currentMode !== 'url') return;
          singleUrlImgObj = img;
          singleUrlIsCorsClean = isCorsClean;
          initCropper(img);
        }, (err) => {
          if (currentMode !== 'url') return;
          singleUrlImgObj = null;
          if (cropperContainer) {
            cropperContainer.style.display = 'block';
            drawCanvasError(cropperCanvas, 'Image link could not be loaded');
          }
        });
      }, 350);
    });
  }

  // Handle dropzone click & file selection
  if (dropzoneBox && subFile) {
    dropzoneBox.addEventListener('click', (e) => {
      if (btnRemoveFile && (e.target === btnRemoveFile || btnRemoveFile.contains(e.target))) {
        return;
      }
      if (cropperContainer && (e.target === cropperContainer || cropperContainer.contains(e.target))) {
        return;
      }
      subFile.click();
    });

    ['dragenter', 'dragover'].forEach(evt => {
      dropzoneBox.addEventListener(evt, (e) => {
        e.preventDefault();
        dropzoneBox.classList.add('dragover');
      });
    });

    ['dragleave', 'drop'].forEach(evt => {
      dropzoneBox.addEventListener(evt, (e) => {
        e.preventDefault();
        dropzoneBox.classList.remove('dragover');
      });
    });

    dropzoneBox.addEventListener('drop', (e) => {
      const files = e.dataTransfer.files;
      if (files && files.length > 0) {
        handleFileSelect(files[0]);
      }
    });

    subFile.addEventListener('change', () => {
      if (subFile.files && subFile.files.length > 0) {
        handleFileSelect(subFile.files[0]);
      }
    });

    if (btnRemoveFile) {
      btnRemoveFile.addEventListener('click', (e) => {
        e.stopPropagation();
        selectedFile = null;
        selectedFileMeta = null;
        cropImageObj = null;
        subFile.value = '';
        dropzonePrompt.style.display = 'block';
        dropzonePreview.style.display = 'none';
        if (cropperContainer) cropperContainer.style.display = 'none';
      });
    }
  }

  const ALLOWED_IMAGE_MIMES = ['image/jpeg', 'image/png', 'image/webp'];
  const ALLOWED_IMAGE_EXTS = ['.jpg', '.jpeg', '.png', '.webp'];
  const MAX_FILE_SIZE_BYTES = 25 * 1024 * 1024; // 25 MB limit

  function isValidImageFile(file) {
    if (!file) return { valid: false, error: 'No file selected.' };
    const ext = '.' + (file.name.split('.').pop() || '').toLowerCase();
    if (!ALLOWED_IMAGE_MIMES.includes(file.type) || !ALLOWED_IMAGE_EXTS.includes(ext)) {
      return {
        valid: false,
        error: 'Invalid file format. Only standard raster images (JPG, PNG, WebP) are compatible with KOReader screensavers. Vector/SVG, executable files, and scripts are strictly disallowed.'
      };
    }
    if (file.size > MAX_FILE_SIZE_BYTES) {
      return {
        valid: false,
        error: `File size exceeds 25 MB limit (${(file.size / (1024 * 1024)).toFixed(1)} MB).`
      };
    }
    return { valid: true };
  }

  function handleFileSelect(file) {
    const check = isValidImageFile(file);
    if (!check.valid) {
      alert(check.error);
      return;
    }

    selectedFile = file;
    const reader = new FileReader();
    reader.onload = (e) => {
      previewImg.src = e.target.result;
      const img = new Image();
      img.onload = () => {
        if (img.width < 200 || img.height < 200) {
          alert(`Image dimensions (${img.width}×${img.height} px) are too small for an e-reader screensaver. Minimum resolution is 200×200 px.`);
          selectedFile = null;
          return;
        }
        const kb = (file.size / 1024).toFixed(0);
        selectedFileMeta = `${img.width} × ${img.height} px · ${kb} KB`;
        previewFilename.textContent = file.name;
        previewSpecs.textContent = selectedFileMeta;
        dropzonePrompt.style.display = 'none';
        dropzonePreview.style.display = 'flex';
        initCropper(img);
      };
      img.onerror = () => {
        alert('Failed to decode image data. The file appears to be corrupted or invalid.');
        selectedFile = null;
      };
      img.src = e.target.result;
    };
    reader.readAsDataURL(file);
  }

  // Helper for fetch with timeout
  function fetchWithTimeout(url, options, timeoutMs = 35000) {
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), timeoutMs);
    return fetch(url, { ...options, signal: controller.signal })
      .finally(() => clearTimeout(timeoutId));
  }

  let cachedWorkingTier = 'freeimage'; // Default to FreeImage for direct image hosting with open CORS

  // Upload file anonymously using a 4-tier resilient cascade with dynamic timeouts
  async function uploadImageFile(file, fileName = 'screensaver.jpg', statusCallback = null) {
    const cleanFileName = (fileName || 'screensaver.jpg').replace(/[^a-zA-Z0-9._-]/g, '_');
    const fileSize = (file && file.size) ? file.size : 1024 * 1024;
    // Responsive timeout: 12s base, up to 35s for huge files
    const timeoutMs = Math.max(12000, Math.min(35000, Math.round(fileSize / 250)));

    const tryTmpFiles = async () => {
      try {
        if (statusCallback) statusCallback('Uploading to CDN (TmpFiles)...');
        const formData = new FormData();
        formData.append('file', file, cleanFileName);
        const res = await fetchWithTimeout('https://tmpfiles.org/api/v1/upload', {
          method: 'POST',
          body: formData
        }, timeoutMs);
        if (res.ok) {
          const data = await res.json();
          if (data && data.data && data.data.url) {
            console.log('TmpFiles upload successful:', data.data.url);
            cachedWorkingTier = 'tmpfiles';
            return data.data.url;
          }
        }
      } catch (err) {
        console.warn('TmpFiles upload failed:', err);
      }
      return null;
    };

    const tryFreeImage = async () => {
      try {
        if (statusCallback) statusCallback('Uploading to CDN (FreeImage)...');
        const formData = new FormData();
        formData.append('key', '6d207e02198a847aa98d0a2a901485a5');
        formData.append('action', 'upload');
        formData.append('format', 'json');
        formData.append('source', file, cleanFileName);
        const res = await fetchWithTimeout('https://freeimage.host/api/1/upload', {
          method: 'POST',
          body: formData
        }, timeoutMs);
        if (res.ok) {
          const data = await res.json();
          if (data && data.image && data.image.url) {
            console.log('FreeImage upload successful:', data.image.url);
            cachedWorkingTier = 'freeimage';
            return data.image.url;
          }
        }
      } catch (err) {
        console.warn('FreeImage upload failed:', err);
      }
      return null;
    };

    const tryLitterbox = async () => {
      try {
        if (statusCallback) statusCallback('Uploading to Catbox (Tier 1)...');
        const formData = new FormData();
        formData.append('reqtype', 'fileupload');
        formData.append('time', '72h');
        formData.append('fileToUpload', file, cleanFileName);
        const res = await fetchWithTimeout('https://litterbox.catbox.moe/resources/internals/api.php', {
          method: 'POST',
          body: formData
        }, timeoutMs);
        if (res.ok) {
          const text = await res.text();
          if (text && text.trim().startsWith('http')) {
            console.log('Litterbox upload successful:', text.trim());
            cachedWorkingTier = 'litterbox';
            return text.trim();
          }
        }
      } catch (err) {
        console.warn('Litterbox upload failed:', err);
      }
      return null;
    };

    const tryCatbox = async () => {
      try {
        if (statusCallback) statusCallback('Uploading to Catbox (Tier 2)...');
        const formData = new FormData();
        formData.append('reqtype', 'fileupload');
        formData.append('fileToUpload', file, cleanFileName);
        const res = await fetchWithTimeout('https://catbox.moe/user/api.php', {
          method: 'POST',
          body: formData
        }, timeoutMs);
        if (res.ok) {
          const text = await res.text();
          if (text && text.trim().startsWith('http')) {
            console.log('Catbox upload successful:', text.trim());
            cachedWorkingTier = 'catbox';
            return text.trim();
          }
        }
      } catch (err) {
        console.warn('Catbox upload failed:', err);
      }
      return null;
    };

    // Build execution order: try cached working tier first
    const tierMap = {
      'tmpfiles': tryTmpFiles,
      'freeimage': tryFreeImage,
      'litterbox': tryLitterbox,
      'catbox': tryCatbox
    };

    const order = ['freeimage', 'litterbox', 'catbox', 'tmpfiles'];
    if (cachedWorkingTier && tierMap[cachedWorkingTier]) {
      const idx = order.indexOf(cachedWorkingTier);
      if (idx > -1) {
        order.splice(idx, 1);
        order.unshift(cachedWorkingTier);
      }
    }

    for (const tierName of order) {
      const fn = tierMap[tierName];
      const url = await fn();
      if (url) return url;
    }

    return null;
  }

  // Interactive 3:4 Cropper Module
  const cropperContainer = document.getElementById('cropper-container');
  const cropperCanvas = document.getElementById('cropper-canvas');
  const cropZoomSlider = document.getElementById('crop-zoom-slider');
  const zoomValLabel = document.getElementById('zoom-val');
  const btnAutoFocal = document.getElementById('btn-auto-focal');

  let cropImageObj = null;
  let cropState = {
    zoom: 1,
    offsetX: 0,
    offsetY: 0,
    isDragging: false,
    startX: 0,
    startY: 0
  };

  const FRAME_W = 270;
  const FRAME_H = 360; // 3:4 ratio

  function initCropper(imgObj) {
    cropImageObj = imgObj;
    cropState.zoom = 1;
    if (cropZoomSlider) cropZoomSlider.value = 1;
    if (zoomValLabel) zoomValLabel.textContent = '1.0x';

    if (cropperCanvas) {
      cropperCanvas.width = FRAME_W;
      cropperCanvas.height = FRAME_H;
    }

    autoDetectFocalPoint();
    if (cropperContainer) cropperContainer.style.display = 'block';
  }

  // --- Shared Cropper Math & Rendering Utilities ---
  function computeFocalPointOffsets(imgObj, zoom = 1) {
    if (!imgObj) return { offsetX: 0, offsetY: 0 };
    const imgW = imgObj.naturalWidth || imgObj.width || 1200;
    const imgH = imgObj.naturalHeight || imgObj.height || 1600;

    const baseScale = Math.max(FRAME_W / imgW, FRAME_H / imgH);
    const scaledW = imgW * baseScale * zoom;
    const scaledH = imgH * baseScale * zoom;

    try {
      const sampleCanvas = document.createElement('canvas');
      const ctx = sampleCanvas.getContext('2d');
      const sW = 64, sH = 64;
      sampleCanvas.width = sW;
      sampleCanvas.height = sH;
      ctx.drawImage(imgObj, 0, 0, sW, sH);
      const imgData = ctx.getImageData(0, 0, sW, sH).data;

      let maxVar = -1;
      let bestX = sW / 2, bestY = sH / 2;

      const step = 8;
      for (let y = 0; y < sH; y += step) {
        for (let x = 0; x < sW; x += step) {
          let sum = 0, count = 0;
          for (let cy = y; cy < y + step && cy < sH; cy++) {
            for (let cx = x; cx < x + step && cx < sW; cx++) {
              const idx = (cy * sW + cx) * 4;
              const lum = 0.299 * imgData[idx] + 0.587 * imgData[idx + 1] + 0.114 * imgData[idx + 2];
              sum += lum;
              count++;
            }
          }
          const mean = sum / count;
          let variance = 0;
          for (let cy = y; cy < y + step && cy < sH; cy++) {
            for (let cx = x; cx < x + step && cx < sW; cx++) {
              const idx = (cy * sW + cx) * 4;
              const lum = 0.299 * imgData[idx] + 0.587 * imgData[idx + 1] + 0.114 * imgData[idx + 2];
              variance += Math.pow(lum - mean, 2);
            }
          }
          if (variance > maxVar) {
            maxVar = variance;
            bestX = x + step / 2;
            bestY = y + step / 2;
          }
        }
      }

      const focalPctX = bestX / sW;
      const focalPctY = bestY / sH;

      let offX = (FRAME_W / 2) - (scaledW * focalPctX);
      let offY = (FRAME_H / 2) - (scaledH * focalPctY);
      return clampOffsetValues(scaledW, scaledH, offX, offY);
    } catch (err) {
      let offX = (FRAME_W - scaledW) / 2;
      let offY = (FRAME_H - scaledH) / 2;
      return clampOffsetValues(scaledW, scaledH, offX, offY);
    }
  }

  function clampOffsetValues(scaledW, scaledH, offX, offY) {
    const padX = Math.max(0, (FRAME_W - scaledW) / 2);
    const padY = Math.max(0, (FRAME_H - scaledH) / 2);

    const minX = Math.min(0, FRAME_W - scaledW) - padX;
    const maxX = Math.max(0, FRAME_W - scaledW) + padX;
    const minY = Math.min(0, FRAME_H - scaledH) - padY;
    const maxY = Math.max(0, FRAME_H - scaledH) + padY;

    return {
      offsetX: Math.max(minX, Math.min(maxX, offX)),
      offsetY: Math.max(minY, Math.min(maxY, offY))
    };
  }

  function renderCropCanvas(canvas, imgObj, cState, showGuides = true, isTransparent = false) {
    if (!canvas || !imgObj) return;
    const ctx = canvas.getContext('2d');
    const imgW = imgObj.naturalWidth || imgObj.width || 1200;
    const imgH = imgObj.naturalHeight || imgObj.height || 1600;

    const baseScale = Math.max(FRAME_W / imgW, FRAME_H / imgH);
    const scaledW = imgW * baseScale * (cState.zoom || 1);
    const scaledH = imgH * baseScale * (cState.zoom || 1);

    const clamped = clampOffsetValues(scaledW, scaledH, cState.offsetX, cState.offsetY);
    cState.offsetX = clamped.offsetX;
    cState.offsetY = clamped.offsetY;

    ctx.clearRect(0, 0, FRAME_W, FRAME_H);

    ctx.drawImage(imgObj, cState.offsetX, cState.offsetY, scaledW, scaledH);

    if (showGuides) {
      // Rule of thirds grid overlay
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.25)';
      ctx.lineWidth = 1;
      ctx.setLineDash([4, 4]);

      ctx.beginPath();
      ctx.moveTo(FRAME_W / 3, 0); ctx.lineTo(FRAME_W / 3, FRAME_H);
      ctx.moveTo((FRAME_W / 3) * 2, 0); ctx.lineTo((FRAME_W / 3) * 2, FRAME_H);
      ctx.moveTo(0, FRAME_H / 3); ctx.lineTo(FRAME_W, FRAME_H / 3);
      ctx.moveTo(0, (FRAME_H / 3) * 2); ctx.lineTo(FRAME_W, (FRAME_H / 3) * 2);
      ctx.stroke();
      ctx.setLineDash([]);

      // Draw 3:4 E-Ink Screen Outline Border
      ctx.strokeStyle = 'rgba(139, 92, 246, 0.8)';
      ctx.lineWidth = 2;
      ctx.strokeRect(1, 1, FRAME_W - 2, FRAME_H - 2);

      // Draw Cyan Corner Brackets
      const cLen = 16;
      ctx.strokeStyle = '#06b6d4';
      ctx.lineWidth = 3;
      ctx.beginPath();
      // Top-Left
      ctx.moveTo(0, cLen); ctx.lineTo(0, 0); ctx.lineTo(cLen, 0);
      // Top-Right
      ctx.moveTo(FRAME_W - cLen, 0); ctx.lineTo(FRAME_W, 0); ctx.lineTo(FRAME_W, cLen);
      // Bottom-Left
      ctx.moveTo(0, FRAME_H - cLen); ctx.lineTo(0, FRAME_H); ctx.lineTo(cLen, FRAME_H);
      // Bottom-Right
      ctx.moveTo(FRAME_W - cLen, FRAME_H); ctx.lineTo(FRAME_W, FRAME_H); ctx.lineTo(FRAME_W, FRAME_H - cLen);
      ctx.stroke();
    }
  }

  function drawCanvasLoading(canvas, label = 'Loading image preview... ⏳') {
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    const isLight = document.documentElement.getAttribute('data-theme') === 'light' ||
      (!document.documentElement.hasAttribute('data-theme') && window.matchMedia('(prefers-color-scheme: light)').matches);
    ctx.clearRect(0, 0, FRAME_W, FRAME_H);

    ctx.strokeStyle = 'rgba(16, 185, 129, 0.4)';
    ctx.lineWidth = 1;
    ctx.setLineDash([4, 4]);
    ctx.strokeRect(8, 8, FRAME_W - 16, FRAME_H - 16);
    ctx.setLineDash([]);

    ctx.fillStyle = isLight ? '#059669' : '#6ee7b7';
    ctx.font = '500 13px system-ui, -apple-system, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(label, FRAME_W / 2, FRAME_H / 2);
  }

  function drawCanvasError(canvas, message = 'Could not load image') {
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    ctx.clearRect(0, 0, FRAME_W, FRAME_H);

    ctx.strokeStyle = 'rgba(239, 68, 68, 0.6)';
    ctx.lineWidth = 2;
    ctx.strokeRect(4, 4, FRAME_W - 8, FRAME_H - 8);

    ctx.fillStyle = '#ef4444';
    ctx.font = 'bold 14px system-ui, -apple-system, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText('⚠️ Failed to Load Image', FRAME_W / 2, FRAME_H / 2 - 24);

    ctx.fillStyle = '#94a3b8';
    ctx.font = '11px system-ui, -apple-system, sans-serif';
    ctx.fillText('Image URL could not be retrieved or', FRAME_W / 2, FRAME_H / 2 + 6);
    ctx.fillText('is not a direct image file.', FRAME_W / 2, FRAME_H / 2 + 24);
    ctx.fillText('Please check URL or upload file directly.', FRAME_W / 2, FRAME_H / 2 + 42);
  }

  function loadDirectImageUrl(url, onLoaded, onError) {
    if (!url) {
      if (onError) onError(new Error('No URL specified'));
      return;
    }

    // Step 1: Attempt loading with crossOrigin = 'Anonymous'
    // If remote server provides CORS headers, the canvas remains clean for blob export
    const corsImg = new Image();
    corsImg.crossOrigin = 'Anonymous';
    let settled = false;

    corsImg.onload = () => {
      if (settled) return;
      settled = true;
      if (onLoaded) onLoaded(corsImg, true); // true = corsClean
    };

    corsImg.onerror = () => {
      if (settled) return;
      // Step 2: Fallback to standard Image loading WITHOUT crossOrigin
      // This allows the browser to display and manipulate the image on canvas (ctx.drawImage),
      // bypassing CORS restrictions so users can see, pan, zoom, and frame their wallpaper!
      console.log(`[Cropper] Direct CORS restricted for ${url}; falling back to standard image display mode.`);
      const directImg = new Image();
      directImg.onload = () => {
        if (settled) return;
        settled = true;
        if (onLoaded) onLoaded(directImg, false); // false = tainted canvas
      };
      directImg.onerror = (err) => {
        if (settled) return;
        settled = true;
        console.warn(`[Cropper] Failed to load image from URL ${url}:`, err);
        if (onError) onError(err);
      };
      directImg.src = url;
    };

    corsImg.src = url;
  }

  function loadQueueItemImage(item, onLoaded, onError) {
    if (item.imgObj && (item.imgObj.naturalWidth || item.imgObj.width)) {
      if (onLoaded) onLoaded(item.imgObj, item.isCorsClean !== false);
      return;
    }

    if (item.file) {
      const localImg = new Image();
      localImg.onload = () => {
        item.imgObj = localImg;
        item.isCorsClean = true;
        item.loadStatus = 'loaded';
        if (onLoaded) onLoaded(localImg, true);
      };
      localImg.onerror = (err) => {
        item.loadStatus = 'error';
        if (onError) onError(err);
      };
      localImg.src = URL.createObjectURL(item.file);
      return;
    }

    const targetUrl = item.url || item.previewUrl;
    item.loadStatus = 'loading';
    loadDirectImageUrl(targetUrl, (img, isCorsClean) => {
      item.imgObj = img;
      item.isCorsClean = isCorsClean;
      item.loadStatus = 'loaded';
      if (onLoaded) onLoaded(img, isCorsClean);
    }, (err) => {
      item.loadStatus = 'error';
      if (onError) onError(err);
    });
  }

  function renderExportBlob(imgObj, cState, fileType = 'image/jpeg', fileName = '', isTransparent = false) {
    return new Promise((resolve) => {
      if (!imgObj) {
        resolve(null);
        return;
      }
      try {
        const outCanvas = document.createElement('canvas');
        const TARGET_W = 1860;
        const TARGET_H = 2480;
        outCanvas.width = TARGET_W;
        outCanvas.height = TARGET_H;
        const ctx = outCanvas.getContext('2d');

        const imgW = imgObj.naturalWidth || imgObj.width || 1200;
        const imgH = imgObj.naturalHeight || imgObj.height || 1600;

        const baseScale = Math.max(FRAME_W / imgW, FRAME_H / imgH);
        const scaledW = imgW * baseScale * (cState.zoom || 1);
        const scaledH = imgH * baseScale * (cState.zoom || 1);

        const scaleFactor = TARGET_W / FRAME_W;
        const drawX = cState.offsetX * scaleFactor;
        const drawY = cState.offsetY * scaleFactor;
        const drawW = scaledW * scaleFactor;
        const drawH = scaledH * scaleFactor;

        const isPng = (fileType === 'image/png' || (fileName && fileName.toLowerCase().endsWith('.png')));

        if (!isPng && !isTransparent) {
          ctx.fillStyle = '#000000';
          ctx.fillRect(0, 0, TARGET_W, TARGET_H);
        } else {
          ctx.clearRect(0, 0, TARGET_W, TARGET_H);
        }
        ctx.drawImage(imgObj, drawX, drawY, drawW, drawH);

        const exportMime = (isPng || isTransparent) ? 'image/png' : 'image/jpeg';
        const exportQuality = (isPng || isTransparent) ? undefined : 0.92;

        outCanvas.toBlob((blob) => {
          resolve(blob);
        }, exportMime, exportQuality);
      } catch (err) {
        console.warn('Canvas export toBlob prevented by CORS restriction:', err);
        resolve(null);
      }
    });
  }

  function renderThumbnailDataUrl(imgObj, cState, thumbW = 76, thumbH = 101, isTransparent = false) {
    if (!imgObj) return '';
    try {
      const tCanvas = document.createElement('canvas');
      tCanvas.width = thumbW;
      tCanvas.height = thumbH;
      const ctx = tCanvas.getContext('2d');

      const imgW = imgObj.naturalWidth || imgObj.width || 1200;
      const imgH = imgObj.naturalHeight || imgObj.height || 1600;

      const baseScale = Math.max(FRAME_W / imgW, FRAME_H / imgH);
      const scaledW = imgW * baseScale * (cState.zoom || 1);
      const scaledH = imgH * baseScale * (cState.zoom || 1);

      const scaleFactor = thumbW / FRAME_W;
      const drawX = cState.offsetX * scaleFactor;
      const drawY = cState.offsetY * scaleFactor;
      const drawW = scaledW * scaleFactor;
      const drawH = scaledH * scaleFactor;

      if (!isTransparent) {
        ctx.fillStyle = '#000000';
        ctx.fillRect(0, 0, thumbW, thumbH);
      } else {
        ctx.clearRect(0, 0, thumbW, thumbH);
      }
      ctx.drawImage(imgObj, drawX, drawY, drawW, drawH);
      return tCanvas.toDataURL('image/jpeg', 0.85);
    } catch (err) {
      console.warn('Thumbnail export toDataURL prevented by CORS:', err);
      return '';
    }
  }

  function autoDetectFocalPoint() {
    if (!cropImageObj || !cropperCanvas) return;
    const offsets = computeFocalPointOffsets(cropImageObj, cropState.zoom);
    cropState.offsetX = offsets.offsetX;
    cropState.offsetY = offsets.offsetY;
    drawCropper();
  }

  function drawCropper() {
    if (!cropImageObj || !cropperCanvas) return;
    const isTransCat = document.getElementById('sub-category') && document.getElementById('sub-category').value.toLowerCase().includes('transparent');
    renderCropCanvas(cropperCanvas, cropImageObj, cropState, true, isTransCat);
  }

  if (cropperCanvas) {
    cropperCanvas.addEventListener('mousedown', (e) => {
      cropState.isDragging = true;
      cropState.startX = e.clientX - cropState.offsetX;
      cropState.startY = e.clientY - cropState.offsetY;
    });

    window.addEventListener('mousemove', (e) => {
      if (!cropState.isDragging) return;
      cropState.offsetX = e.clientX - cropState.startX;
      cropState.offsetY = e.clientY - cropState.startY;
      drawCropper();
    });

    window.addEventListener('mouseup', () => {
      cropState.isDragging = false;
    });

    cropperCanvas.addEventListener('touchstart', (e) => {
      if (e.touches.length === 1) {
        cropState.isDragging = true;
        cropState.startX = e.touches[0].clientX - cropState.offsetX;
        cropState.startY = e.touches[0].clientY - cropState.offsetY;
      }
    });

    window.addEventListener('touchmove', (e) => {
      if (!cropState.isDragging || e.touches.length !== 1) return;
      cropState.offsetX = e.touches[0].clientX - cropState.startX;
      cropState.offsetY = e.touches[0].clientY - cropState.startY;
      drawCropper();
    });

    window.addEventListener('touchend', () => {
      cropState.isDragging = false;
    });
  }

  if (cropZoomSlider) {
    cropZoomSlider.addEventListener('input', (e) => {
      cropState.zoom = parseFloat(e.target.value);
      if (zoomValLabel) zoomValLabel.textContent = cropState.zoom.toFixed(1) + 'x';
      drawCropper();
    });
  }

  if (btnAutoFocal) {
    btnAutoFocal.addEventListener('click', (e) => {
      e.preventDefault();
      autoDetectFocalPoint();
    });
  }

  function getCroppedBlob() {
    if (!cropImageObj) return Promise.resolve(selectedFile);
    const isTransCat = document.getElementById('sub-category') && document.getElementById('sub-category').value.toLowerCase().includes('transparent');
    return renderExportBlob(cropImageObj, cropState, selectedFile ? selectedFile.type : 'image/jpeg', selectedFile ? selectedFile.name : '', isTransCat)
      .then(blob => blob || selectedFile);
  }

  // --- Storefront submissions service (no GitHub account needed) ---
  // When the service is reachable the form sends straight to it: the submitter
  // confirms by email and a maintainer reviews before anything is public.
  // If it can't be reached, the form keeps using the GitHub issue route.
  const DEFAULT_SUBMIT_API = 'https://storefront-submit.jimmypautz.com';
  const submitApiOverride = new URLSearchParams(window.location.search).get('submitApi') || '';
  // Only a local test server may override the address (prevents look-alike links).
  const SUBMIT_API = /^http:\/\/(localhost|127\.0\.0\.1):\d+$/.test(submitApiOverride) ? submitApiOverride : DEFAULT_SUBMIT_API;
  const submitService = { ready: false, widgetId: null, useGitHub: false };
  const identityBox = document.getElementById('sf-submit-identity');
  const doneBox = document.getElementById('sf-submit-done');
  const subEmail = document.getElementById('sub-email');
  const modeBar = document.querySelector('#submit-section .form-card > .toggle-mode-bar');
  const bulkBox = document.getElementById('bulk-submit-container');

  function serviceActive() {
    return submitService.ready && !submitService.useGitHub;
  }

  function setSubmitButtonsLabel() {
    if (btnSubmitIssue && !btnSubmitIssue.disabled) {
      btnSubmitIssue.textContent = serviceActive() ? 'Submit for Review →' : 'Continue to GitHub Submission →';
    }
  }

  function loadTurnstile(siteKey) {
    const render = () => {
      if (window.turnstile && submitService.widgetId === null) {
        submitService.widgetId = window.turnstile.render('#sf-turnstile', { sitekey: siteKey, theme: 'auto' });
      }
    };
    if (window.turnstile) { render(); return; }
    window.sfTurnstileReady = render;
    const script = document.createElement('script');
    script.src = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit&onload=sfTurnstileReady';
    script.async = true;
    document.head.appendChild(script);
  }

  async function initSubmitService() {
    try {
      const res = await fetchWithTimeout(`${SUBMIT_API}/api/config`, {}, 6000);
      if (!res.ok) return;
      const cfg = await res.json();
      if (!cfg.ok || !cfg.turnstileSiteKey) return;
      submitService.ready = true;
      if (identityBox) identityBox.hidden = false;
      try {
        const savedEmail = localStorage.getItem('sfSubmitEmail');
        if (savedEmail && subEmail && !subEmail.value) subEmail.value = savedEmail;
      } catch (_) {}
      loadTurnstile(cfg.turnstileSiteKey);
      setSubmitButtonsLabel();
    } catch (e) {
      console.log('Submissions service unavailable; using GitHub issues.', e);
    }
  }
  initSubmitService();

  const useGitHubLink = document.getElementById('sf-use-github');
  if (useGitHubLink) {
    useGitHubLink.addEventListener('click', (e) => {
      e.preventDefault();
      submitService.useGitHub = true;
      if (identityBox) identityBox.hidden = true;
      setSubmitButtonsLabel();
      showToast('Submitting as a GitHub issue instead.');
    });
  }

  function showSubmitDone(count, trusted) {
    const text = document.getElementById('sf-submit-done-text');
    const heading = doneBox ? doneBox.querySelector('h2') : null;
    const oldDev = document.getElementById('sf-dev-link');
    if (oldDev) oldDev.remove();
    if (heading) heading.textContent = trusted ? 'Thanks for submitting!' : 'Check your email';
    if (text) {
      const who = subEmail ? subEmail.value.trim() : 'your email';
      text.textContent = trusted
        ? `Your ${count === 1 ? 'wallpaper is' : count + ' wallpapers are'} in the review queue. You confirmed ${who} before in this browser, so there's nothing else to do. We'll email you once it's reviewed.`
        : `We sent a confirmation link to ${who}. Open it within 24 hours and your ${count === 1 ? 'wallpaper goes' : count + ' wallpapers go'} to the review queue. We'll email you again once it's reviewed.`;
    }
    if (identityBox) identityBox.hidden = true;
    if (modeBar) modeBar.style.display = 'none';
    if (submitForm) submitForm.style.display = 'none';
    if (bulkBox) bulkBox.style.display = 'none';
    if (doneBox) {
      doneBox.hidden = false;
      doneBox.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }
  }

  const submitAnotherBtn = document.getElementById('sf-submit-another');
  if (submitAnotherBtn) {
    submitAnotherBtn.addEventListener('click', () => {
      if (doneBox) doneBox.hidden = true;
      if (modeBar) modeBar.style.display = '';
      if (identityBox) identityBox.hidden = !serviceActive();
      const singleBtn = document.getElementById('btn-submit-single');
      const singleMode = !singleBtn || singleBtn.classList.contains('active');
      if (submitForm) submitForm.style.display = singleMode ? 'block' : 'none';
      if (bulkBox) bulkBox.style.display = singleMode ? 'none' : 'block';
    });
  }

  // entries: [{ title, author, authorUrl, category, tags, blob?, fileName?, imageUrl? }]
  async function sendToSubmitService(entries, agreed) {
    const email = subEmail ? subEmail.value.trim() : '';
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email)) {
      alert('Please enter your email address so we can confirm your submission.');
      if (subEmail) subEmail.focus();
      return false;
    }
    const token = window.turnstile && submitService.widgetId !== null ? window.turnstile.getResponse(submitService.widgetId) : '';
    if (!token) {
      alert('Please wait for the anti-spam check above to finish (or tick it), then submit again.');
      return false;
    }
    const form = new FormData();
    form.append('email', email);
    form.append('agree', agreed ? 'yes' : 'no');
    form.append('turnstileToken', token);
    try {
      const trust = localStorage.getItem('sfSubmitTrust');
      if (trust) form.append('trustToken', trust);
    } catch (_) {}
    const metas = entries.map((en, i) => {
      if (en.blob) form.append(`image${i}`, en.blob, en.fileName || `wallpaper-${i + 1}.jpg`);
      return {
        title: en.title, author: en.author, authorUrl: en.authorUrl || '',
        category: en.category, tags: en.tags || '',
        imageUrl: en.blob ? '' : (en.imageUrl || ''),
      };
    });
    form.append('items', JSON.stringify(metas));
    try {
      const res = await fetchWithTimeout(`${SUBMIT_API}/api/submit`, { method: 'POST', body: form }, 90000);
      const data = await res.json().catch(() => ({ ok: false, error: `Server error (${res.status})` }));
      if (!res.ok || !data.ok) {
        alert(data.error || 'Submission failed. Please try again.');
        return false;
      }
      try { localStorage.setItem('sfSubmitEmail', email); } catch (_) {}
      showSubmitDone(data.count || entries.length, Boolean(data.trusted));
      // Only a local test server (DEV_MODE) returns this: show the link it would have emailed.
      if (data.devVerifyUrl && /^http:\/\/(localhost|127\.0\.0\.1):\d+\/verify\?t=[0-9a-f]+$/.test(data.devVerifyUrl)) {
        const text = document.getElementById('sf-submit-done-text');
        if (text) {
          const old = document.getElementById('sf-dev-link');
          if (old) old.remove();
          const p = document.createElement('p');
          p.id = 'sf-dev-link';
          p.innerHTML = 'Local test: no email is sent. <a target="_blank" rel="noopener">Open the confirmation link</a>';
          p.querySelector('a').href = data.devVerifyUrl;
          text.after(p);
        }
      }
      return true;
    } catch (err) {
      alert('Could not reach the submission service. Please check your connection and try again.');
      return false;
    } finally {
      if (window.turnstile && submitService.widgetId !== null) window.turnstile.reset(submitService.widgetId);
    }
  }

  async function submitSingleViaService(title, author, category) {
    const subAuthorInput = document.getElementById('sub-author');
    const authorVal = subAuthorInput ? subAuthorInput.value.trim() : author;
    const parsedAuthor = extractAuthorFromUrl(authorVal);
    const authorUrl = (subAuthorInput && subAuthorInput.dataset.authorUrl) || parsedAuthor.url || '';
    const authorName = parsedAuthor.url ? parsedAuthor.name : (authorVal || 'Community');
    const tagsEl = document.getElementById('sub-tags');
    const agreeBox = document.getElementById('sub-agree');
    const entry = { title, author: authorName, authorUrl, category, tags: tagsEl ? tagsEl.value.trim() : '' };

    if (currentMode === 'file') {
      if (!selectedFile) {
        alert('Please select an image file to upload.');
        return;
      }
      entry.blob = await getCroppedBlob();
      entry.fileName = selectedFile.name || 'wallpaper.jpg';
    } else {
      const rawUrl = subUrl ? subUrl.value.trim() : '';
      if (!rawUrl) {
        alert('Please enter a valid image URL.');
        return;
      }
      entry.imageUrl = rawUrl;
      if (cropImageObj && singleUrlImgObj) {
        try {
          const isTrans = category.toLowerCase().includes('transparent');
          const blob = await renderExportBlob(cropImageObj, cropState, 'image/jpeg', 'wallpaper.jpg', isTrans);
          if (blob) { entry.blob = blob; entry.fileName = 'wallpaper.jpg'; }
        } catch (cropErr) {
          console.log('Using the original link; the browser blocked exporting the crop.', cropErr);
        }
      }
    }

    if (btnSubmitIssue) { btnSubmitIssue.disabled = true; btnSubmitIssue.textContent = 'Uploading… ⏳'; }
    const ok = await sendToSubmitService([entry], agreeBox ? agreeBox.checked : false);
    if (btnSubmitIssue) { btnSubmitIssue.disabled = false; setSubmitButtonsLabel(); }
    if (ok && submitForm) {
      submitForm.reset();
      if (btnRemoveFile) btnRemoveFile.click();
    }
  }

  // Submission Form Submit Handler
  if (submitForm) {
    submitForm.addEventListener('submit', async (e) => {
      e.preventDefault();
      const title = document.getElementById('sub-title').value;
      const author = document.getElementById('sub-author').value;
      const category = document.getElementById('sub-category').value;

      if (serviceActive()) {
        await submitSingleViaService(title, author, category);
        return;
      }

      let imageUrl = '';
      let fileNotice = '';

      if (currentMode === 'file') {
        if (!selectedFile) {
          alert('Please select an image file to upload.');
          return;
        }

        const fileName = selectedFile.name || 'screensaver.jpg';
        const fileMeta = selectedFileMeta || `${(selectedFile.size / 1024).toFixed(0)} KB`;

        if (btnSubmitIssue) {
          btnSubmitIssue.textContent = 'Processing 3:4 crop... ⏳';
          btnSubmitIssue.disabled = true;
        }

        // Get 3:4 cropped image blob
        const fileToUpload = await getCroppedBlob();

        // Copy cropped file to clipboard immediately as a universal convenience/backup
        let copied = false;
        try {
          if (navigator.clipboard && window.ClipboardItem && fileToUpload) {
            await navigator.clipboard.write([
              new ClipboardItem({ [fileToUpload.type || selectedFile.type || 'image/jpeg']: fileToUpload })
            ]);
            copied = true;
          }
        } catch (clipErr) {
          console.log('Clipboard auto-copy note:', clipErr);
        }

        // Try automatic image host upload with status updates
        const uploadedUrl = await uploadImageFile(fileToUpload, fileName, (msg) => {
          if (btnSubmitIssue) btnSubmitIssue.textContent = `${msg} ⏳`;
        });

        if (uploadedUrl) {
          imageUrl = uploadedUrl;
          fileNotice = 'Image automatically uploaded! A Pull Request will be created for review.';
        } else {
          imageUrl = `[Uploaded File: ${fileName} (${fileMeta})]`;
          if (copied) {
            fileNotice = 'Image copied to your clipboard! Press Ctrl+V / Cmd+V in the GitHub issue to attach directly.';
            alert('Image host upload was blocked or timed out. Your cropped image has been copied to your clipboard—simply press Ctrl+V / Cmd+V in the GitHub issue description to attach it!');
          } else {
            fileNotice = 'Image upload was blocked by browser/ad-blocker. Please attach the image file directly in the GitHub issue.';
            alert('Image host upload was blocked or timed out (your browser or ad-blocker may restrict third-party uploads). Please attach or drag-and-drop the image in the GitHub issue!');
          }
        }

        if (btnSubmitIssue) {
          btnSubmitIssue.textContent = 'Continue to GitHub Submission →';
          btnSubmitIssue.disabled = false;
        }
      } else {
        const rawUrl = subUrl ? subUrl.value.trim() : '';
        if (!rawUrl) {
          alert('Please enter a valid image URL.');
          return;
        }
        imageUrl = rawUrl;

        // If user adjusted crop and image is loaded, try exporting cropped blob if CORS allows
        if (cropImageObj && singleUrlImgObj) {
          selectedFileMeta = `${singleUrlImgObj.naturalWidth || singleUrlImgObj.width} × ${singleUrlImgObj.naturalHeight || singleUrlImgObj.height} px · Direct URL`;
          const fileName = rawUrl.split('/').pop().split('?')[0] || 'screensaver.jpg';
          const isTransCat = category.toLowerCase().includes('transparent');

          try {
            if (btnSubmitIssue) {
              btnSubmitIssue.textContent = 'Processing 3:4 crop... ⏳';
              btnSubmitIssue.disabled = true;
            }
            const croppedBlob = await renderExportBlob(cropImageObj, cropState, 'image/jpeg', fileName, isTransCat);
            if (croppedBlob) {
              const uploadedUrl = await uploadImageFile(croppedBlob, fileName, (msg) => {
                if (btnSubmitIssue) btnSubmitIssue.textContent = `${msg} ⏳`;
              });
              if (uploadedUrl) {
                imageUrl = uploadedUrl;
                fileNotice = '3:4 cropped image automatically uploaded! A Pull Request will be created for review.';
              }
            }
          } catch (cropErr) {
            console.log('Single URL cropped export note:', cropErr);
          } finally {
            if (btnSubmitIssue) {
              btnSubmitIssue.textContent = 'Continue to GitHub Submission →';
              btnSubmitIssue.disabled = false;
            }
          }
        }
      }

      const subAuthorInput = document.getElementById('sub-author');
      const authorVal = subAuthorInput ? subAuthorInput.value.trim() : author;
      const parsedAuthor = extractAuthorFromUrl(authorVal);
      const authorUrl = (subAuthorInput && subAuthorInput.dataset.authorUrl) || parsedAuthor.url;
      const finalAuthorName = parsedAuthor.url ? parsedAuthor.name : (authorVal || 'Community');
      const authorLine = authorUrl ? `[${finalAuthorName}](${authorUrl})` : finalAuthorName;

      const subTags = document.getElementById('sub-tags') ? document.getElementById('sub-tags').value.trim() : '';
      const fileName = (currentMode === 'file' && selectedFile) ? selectedFile.name : (imageUrl.split('/').pop().split('?')[0] || 'screensaver.jpg');

      const issueTitle = encodeURIComponent(`Screensaver Submission: ${title}`);
      const bodyLines = [
        `### Screensaver Submission`,
        ``,
        `**Title:** ${title}`,
        `**Author:** ${authorLine}`,
        `**Category:** ${category}`,
        `**Filename:** ${fileName}`,
      ];

      if (subTags) {
        bodyLines.push(`**Tags:** ${subTags}`);
      }

      bodyLines.push(`**Image:** ${imageUrl}`);

      if (imageUrl && imageUrl.startsWith('http')) {
        bodyLines.push(``, `### Image Preview`, `![${title}](${imageUrl})`);
      } else {
        bodyLines.push(
          ``,
          `### 📸 Image Attachment`,
          `*Please paste your image here (**Ctrl+V** / **Cmd+V**), drag and drop the image file, or paste an image URL.*`
        );
      }

      if (selectedFileMeta) {
        bodyLines.push(``, `**Specs:** ${selectedFileMeta}`);
      }
      if (cropImageObj && cropState && (cropState.zoom !== 1 || cropState.offsetX !== 0 || cropState.offsetY !== 0)) {
        bodyLines.push(`**Crop Settings:** 3:4 E-Ink Frame (Zoom: ${cropState.zoom.toFixed(2)}x, Offset: ${Math.round(cropState.offsetX)}, ${Math.round(cropState.offsetY)})`);
      }
      if (fileNotice) {
        bodyLines.push(``, `> 💡 ${fileNotice}`);
      }

      bodyLines.push(``, `---`, `*Submitted via Storefront Screensaver Catalog Site*`);

      const issueBody = encodeURIComponent(bodyLines.join('\n'));
      const repoUrl = 'https://github.com/ultimatejimmy/storefront-screensavers';
      const githubIssueUrl = `${repoUrl}/issues/new?title=${issueTitle}&body=${issueBody}`;

      let newTab = null;
      try {
        newTab = window.open(githubIssueUrl, '_blank');
      } catch (e) {
        newTab = null;
      }
      if (!newTab || newTab.closed || typeof newTab.closed === 'undefined') {
        window.location.href = githubIssueUrl;
      }
    });
  }

  // --- Submission Mode Switcher: Single vs Bulk ---
  const btnSubmitSingle = document.getElementById('btn-submit-single');
  const btnSubmitBulk = document.getElementById('btn-submit-bulk');
  const submitFormEl = document.getElementById('submit-form');
  const bulkSubmitContainer = document.getElementById('bulk-submit-container');

  if (btnSubmitSingle && btnSubmitBulk) {
    btnSubmitSingle.addEventListener('click', () => {
      btnSubmitSingle.classList.add('active');
      btnSubmitBulk.classList.remove('active');
      if (submitFormEl) submitFormEl.style.display = 'block';
      if (bulkSubmitContainer) bulkSubmitContainer.style.display = 'none';
    });

    btnSubmitBulk.addEventListener('click', () => {
      btnSubmitBulk.classList.add('active');
      btnSubmitSingle.classList.remove('active');
      if (submitFormEl) submitFormEl.style.display = 'none';
      if (bulkSubmitContainer) bulkSubmitContainer.style.display = 'block';
    });
  }

  // --- Bulk Queue & Batch Logic ---
  const ALL_SUBMIT_CATEGORIES = [
    'Minimalist',
    'Nature',
    'Architecture',
    'Fantasy',
    'Sci-Fi',
    'Anime',
    'Abstract',
    'Art',
    'Pop Culture',
    'Quotes',
    'Religion',
    'Transparent'
  ];

  const bulkDropzoneBox = document.getElementById('bulk-dropzone-box');
  const subBulkFiles = document.getElementById('sub-bulk-files');
  const bulkQueueList = document.getElementById('bulk-queue-list');
  const bulkBatchToolbar = document.getElementById('bulk-batch-toolbar');
  const btnSubmitBulkAll = document.getElementById('btn-submit-bulk-all');
  const subBulkAgree = document.getElementById('sub-bulk-agree');

  // Batch toolbar elements
  const bulkBatchAuthorInput = document.getElementById('bulk-batch-author-input');
  const btnBatchApplyAuthor = document.getElementById('btn-batch-apply-author');
  const btnBatchApplyCategory = document.getElementById('btn-batch-apply-category');
  const bulkBatchTagsInput = document.getElementById('bulk-batch-tags-input');
  const btnBatchApplyTags = document.getElementById('btn-batch-apply-tags');
  const btnBatchAutofocalAll = document.getElementById('btn-batch-autofocal-all');
  const btnBulkClearAll = document.getElementById('btn-bulk-clear-all');

  // Batch Category Pills Toggle Handler
  const batchCategoryPills = document.querySelectorAll('#batch-category-pills .cat-pill');
  if (batchCategoryPills) {
    batchCategoryPills.forEach(pill => {
      pill.addEventListener('click', (e) => {
        e.preventDefault();
        pill.classList.toggle('active');
      });
    });
  }

  // Modal Editor elements
  const imageEditorModalBackdrop = document.getElementById('image-editor-modal-backdrop');
  const editorModalHeading = document.getElementById('editor-modal-heading');
  const btnCloseEditorModal = document.getElementById('btn-close-editor-modal');
  const btnCancelEditorModal = document.getElementById('btn-cancel-editor-modal');
  const btnSaveEditorModal = document.getElementById('btn-save-editor-modal');
  const modalCropperCanvas = document.getElementById('modal-cropper-canvas');
  const modalCropZoomSlider = document.getElementById('modal-crop-zoom-slider');
  const modalZoomVal = document.getElementById('modal-zoom-val');
  const btnModalAutoFocal = document.getElementById('btn-modal-auto-focal');
  const btnModalCenterFit = document.getElementById('btn-modal-center-fit');
  const modalOrigSpecs = document.getElementById('modal-orig-specs');

  let bulkQueue = []; // items: { id, file, title, author, category, tags, cropState, previewUrl, imgObj }
  let activeModalItem = null;
  let modalCropState = { zoom: 1, offsetX: 0, offsetY: 0, isDragging: false, startX: 0, startY: 0 };

  const btnBulkModeFiles = document.getElementById('btn-bulk-mode-files');
  const btnBulkModeUrls = document.getElementById('btn-bulk-mode-urls');
  const bulkFilesPanel = document.getElementById('bulk-files-panel');
  const bulkUrlsPanel = document.getElementById('bulk-urls-panel');
  const bulkUrlsInput = document.getElementById('bulk-urls-input');
  const btnBulkAddUrls = document.getElementById('btn-bulk-add-urls');

  if (btnBulkModeFiles && btnBulkModeUrls) {
    btnBulkModeFiles.addEventListener('click', () => {
      btnBulkModeFiles.classList.add('active');
      btnBulkModeUrls.classList.remove('active');
      if (bulkFilesPanel) bulkFilesPanel.style.display = 'block';
      if (bulkUrlsPanel) bulkUrlsPanel.style.display = 'none';
    });

    btnBulkModeUrls.addEventListener('click', () => {
      btnBulkModeUrls.classList.add('active');
      btnBulkModeFiles.classList.remove('active');
      if (bulkFilesPanel) bulkFilesPanel.style.display = 'none';
      if (bulkUrlsPanel) bulkUrlsPanel.style.display = 'block';
      if (bulkUrlsInput) bulkUrlsInput.focus();
    });
  }

  if (btnBulkAddUrls && bulkUrlsInput) {
    btnBulkAddUrls.addEventListener('click', () => {
      handleBulkUrls(bulkUrlsInput.value);
    });
  }

  if (bulkDropzoneBox && subBulkFiles) {
    bulkDropzoneBox.addEventListener('click', () => subBulkFiles.click());

    ['dragenter', 'dragover'].forEach(evt => {
      bulkDropzoneBox.addEventListener(evt, (e) => {
        e.preventDefault();
        bulkDropzoneBox.classList.add('dragover');
      });
    });

    ['dragleave', 'drop'].forEach(evt => {
      bulkDropzoneBox.addEventListener(evt, (e) => {
        e.preventDefault();
        bulkDropzoneBox.classList.remove('dragover');
      });
    });

    bulkDropzoneBox.addEventListener('drop', (e) => {
      if (e.dataTransfer.files && e.dataTransfer.files.length > 0) {
        handleBulkFiles(e.dataTransfer.files);
      }
    });

    subBulkFiles.addEventListener('change', () => {
      if (subBulkFiles.files && subBulkFiles.files.length > 0) {
        handleBulkFiles(subBulkFiles.files);
      }
    });
  }

  function handleBulkUrls(urlText) {
    if (!urlText || !urlText.trim()) {
      alert('Please paste at least one image URL.');
      return;
    }

    const lines = urlText.split(/[\r\n,]+/).map(s => s.trim()).filter(Boolean);
    const validUrls = [];
    const urlPattern = /^https?:\/\/.+/i;

    lines.forEach(line => {
      if (urlPattern.test(line)) {
        validUrls.push(line);
      }
    });

    if (validUrls.length === 0) {
      alert('No valid HTTP/HTTPS URLs found. Please enter valid image links (e.g. https://example.com/wallpaper.jpg).');
      return;
    }

    const availableSlots = Math.max(0, 10 - bulkQueue.length);
    if (availableSlots === 0) {
      alert('Batch queue limit reached (maximum 10 wallpapers per batch). Please submit or clear existing items first.');
      return;
    }

    const toAdd = validUrls.slice(0, availableSlots);
    if (validUrls.length > availableSlots) {
      alert(`Only added ${availableSlots} URL(s) to stay within the 10 wallpaper batch limit.`);
    }

    const batchActiveCats = Array.from(document.querySelectorAll('#batch-category-pills .cat-pill.active'))
      .map(p => p.getAttribute('data-value'));
    const defaultCat = batchActiveCats.length > 0 ? batchActiveCats.join(', ') : 'Minimalist';
    const batchAuthor = (bulkBatchAuthorInput && bulkBatchAuthorInput.value.trim()) ? bulkBatchAuthorInput.value.trim() : '';

    toAdd.forEach(url => {
      const qId = 'bulk-url-' + Date.now() + '-' + Math.random().toString(36).substring(2, 7);

      let cleanTitle = 'Wallpaper';
      try {
        const pName = new URL(url).pathname;
        const lastPart = pName.split('/').filter(Boolean).pop() || '';
        const nameWithoutExt = lastPart.replace(/\.[^/.]+$/, '').replace(/[-_]/g, ' ');
        if (nameWithoutExt) {
          cleanTitle = decodeURIComponent(nameWithoutExt);
        }
      } catch (e) {}
      const formattedTitle = cleanTitle.charAt(0).toUpperCase() + cleanTitle.slice(1);

      let extractedFileName = url.split('/').pop().split('?')[0] || 'screensaver.jpg';
      if (!extractedFileName.includes('.')) {
        extractedFileName += '.jpg';
      }

      const queueItem = {
        id: qId,
        file: null,
        url: url,
        fileName: extractedFileName,
        title: formattedTitle,
        author: batchAuthor,
        category: defaultCat,
        tags: '',
        cropState: { zoom: 1, offsetX: 0, offsetY: 0, isCustom: false },
        previewUrl: url,
        imgObj: null,
        loadStatus: 'loading'
      };

      bulkQueue.push(queueItem);

      loadQueueItemImage(queueItem, (loadedImg, isCorsClean) => {
        try {
          const offsets = computeFocalPointOffsets(loadedImg, 1);
          queueItem.cropState.offsetX = offsets.offsetX;
          queueItem.cropState.offsetY = offsets.offsetY;
          const isTrans = queueItem.category.toLowerCase().includes('transparent');
          const thumbUrl = renderThumbnailDataUrl(loadedImg, queueItem.cropState, 76, 101, isTrans);
          if (thumbUrl) {
            queueItem.previewUrl = thumbUrl;
          }
        } catch (corsErr) {
          console.log('Cross-origin canvas preview note:', corsErr);
        }
        renderBulkQueue();
      }, (err) => {
        console.warn('Could not load image preview for URL:', url, err);
        renderBulkQueue();
      });
    });

    renderBulkQueue();
    if (bulkUrlsInput) bulkUrlsInput.value = '';
    showToast(`Added ${toAdd.length} wallpaper URL(s) to batch queue!`);
  }

  function handleBulkFiles(files) {
    const rawFiles = Array.from(files);
    let rejectedCount = 0;
    const validFiles = rawFiles.filter(f => {
      const check = isValidImageFile(f);
      if (!check.valid) {
        rejectedCount++;
        return false;
      }
      return true;
    }).slice(0, 10);

    if (rejectedCount > 0) {
      alert(`${rejectedCount} file(s) were skipped because they are not valid JPG, PNG, or WebP images or exceed 25 MB.`);
    }

    if (validFiles.length === 0) return;

    // Check if batch category pills have selections to apply as default
    const batchActiveCats = Array.from(document.querySelectorAll('#batch-category-pills .cat-pill.active'))
      .map(p => p.getAttribute('data-value'));
    const defaultCat = batchActiveCats.length > 0 ? batchActiveCats.join(', ') : 'Minimalist';
    const batchAuthor = (bulkBatchAuthorInput && bulkBatchAuthorInput.value.trim()) ? bulkBatchAuthorInput.value.trim() : '';

    validFiles.forEach(file => {
      const qId = 'bulk-' + Date.now() + '-' + Math.random().toString(36).substring(2, 7);
      const cleanTitle = file.name.replace(/\.[^/.]+$/, "").replace(/[-_]/g, " ");
      const formattedTitle = cleanTitle.charAt(0).toUpperCase() + cleanTitle.slice(1);

      const queueItem = {
        id: qId,
        file: file,
        title: formattedTitle,
        author: batchAuthor,
        category: defaultCat,
        tags: '',
        cropState: { zoom: 1, offsetX: 0, offsetY: 0, isCustom: false },
        previewUrl: URL.createObjectURL(file),
        imgObj: null
      };

      bulkQueue.push(queueItem);

      // Preload image for focal analysis and 3:4 crop previews
      const img = new Image();
      img.onload = () => {
        queueItem.imgObj = img;
        const offsets = computeFocalPointOffsets(img, 1);
        queueItem.cropState.offsetX = offsets.offsetX;
        queueItem.cropState.offsetY = offsets.offsetY;
        const thumbUrl = renderThumbnailDataUrl(img, queueItem.cropState, 76, 101, queueItem.category.toLowerCase().includes('transparent'));
        if (thumbUrl) {
          queueItem.previewUrl = thumbUrl;
        }
        renderBulkQueue();
      };
      img.src = queueItem.previewUrl;
    });

    renderBulkQueue();
  }

  function renderBulkQueue() {
    if (!bulkQueueList) return;
    bulkQueueList.innerHTML = '';

    if (bulkQueue.length === 0) {
      if (btnSubmitBulkAll) btnSubmitBulkAll.style.display = 'none';
      if (bulkBatchToolbar) bulkBatchToolbar.style.display = 'none';
      return;
    }

    if (bulkBatchToolbar) {
      bulkBatchToolbar.style.display = 'block';
    }

    if (btnSubmitBulkAll) {
      btnSubmitBulkAll.style.display = 'block';
      btnSubmitBulkAll.textContent = `Submit All (${bulkQueue.length}) Wallpapers →`;
    }

    bulkQueue.forEach((item, idx) => {
      const card = document.createElement('div');
      card.className = 'bulk-item-card';

      const currentCats = (item.category || 'Minimalist').split(',').map(c => c.trim()).filter(Boolean);

      const pillsHtml = ALL_SUBMIT_CATEGORIES.map(cat => {
        const isActive = currentCats.includes(cat);
        return `<button type="button" class="tag-btn cat-pill ${isActive ? 'active' : ''}" data-cat="${cat}">${cat}</button>`;
      }).join('');

      let cropStatusText = item.cropState && item.cropState.isCustom
        ? `Crop: adjusted (${item.cropState.zoom.toFixed(1)}× zoom)`
        : `Crop: automatic`;
      let cropBadgeClass = item.cropState && item.cropState.isCustom ? 'bulk-crop-status-badge customized' : 'bulk-crop-status-badge';

      if (item.loadStatus === 'error') {
        cropStatusText = '⚠️ Image link not loading';
        cropBadgeClass = 'bulk-crop-status-badge error';
      } else if (item.loadStatus === 'loading') {
        cropStatusText = 'Loading image…';
        cropBadgeClass = 'bulk-crop-status-badge loading';
      }

      card.innerHTML = `
        <div class="bulk-item-thumb-wrap" title="Click to edit 3:4 crop">
          <img class="bulk-item-thumb" src="${item.previewUrl}" alt="Queue Thumbnail" onerror="this.style.opacity=0.35;">
          <div class="bulk-thumb-edit-overlay">
            <span>✂️</span>
            <span>Edit</span>
          </div>
        </div>
        <div class="bulk-item-fields">
          <input type="text" class="form-control bulk-input-title" data-idx="${idx}" value="${item.title}" placeholder="Title" required>
          <div style="display: flex; gap: 0.5rem;">
            <input type="text" class="form-control bulk-input-author" data-idx="${idx}" value="${item.author}" placeholder="Creator/Artist" style="flex: 1;">
          </div>
          <div class="bulk-item-categories">
            <span class="bulk-item-cat-label">Categories (select all that apply):</span>
            <div class="category-pills bulk-item-category-pills" data-idx="${idx}">
              ${pillsHtml}
            </div>
          </div>
          <input type="text" class="form-control bulk-input-tags" data-idx="${idx}" value="${item.tags || ''}" placeholder="Tags/keywords (e.g. anime, landscape, dark, minimal)...">
          <div class="bulk-card-actions">
            <button type="button" class="btn-bulk-crop-edit" data-idx="${idx}" title="Open 3:4 E-Ink screen cropper">
              <span>✂️</span>
              <span>Edit & Crop (3:4)</span>
            </button>
            <span class="${cropBadgeClass}">${cropStatusText}</span>
          </div>
        </div>
        <button type="button" class="btn-remove bulk-btn-remove" data-idx="${idx}" title="Remove from queue">✕</button>
      `;

      card.querySelector('.bulk-input-title').addEventListener('input', (e) => {
        bulkQueue[idx].title = e.target.value;
      });

      card.querySelector('.bulk-input-author').addEventListener('input', (e) => {
        bulkQueue[idx].author = e.target.value;
      });

      card.querySelector('.bulk-input-author').addEventListener('change', (e) => {
        const val = e.target.value.trim();
        const parsed = extractAuthorFromUrl(val);
        if (parsed.url) {
          bulkQueue[idx].author = parsed.name;
          bulkQueue[idx].authorUrl = parsed.url;
          e.target.value = parsed.name;
          showToast(`Extracted artist "${parsed.name}" from link!`);
        }
      });

      card.querySelectorAll('.bulk-item-category-pills .cat-pill').forEach(pill => {
        pill.addEventListener('click', (e) => {
          e.preventDefault();
          pill.classList.toggle('active');
          const activePills = card.querySelectorAll('.bulk-item-category-pills .cat-pill.active');
          if (activePills.length === 0) {
            pill.classList.add('active'); // keep at least 1 selected
          }
          const selected = Array.from(card.querySelectorAll('.bulk-item-category-pills .cat-pill.active'))
            .map(p => p.getAttribute('data-cat'));
          bulkQueue[idx].category = selected.join(', ');

          if (bulkQueue[idx].imgObj) {
            const isTrans = bulkQueue[idx].category.toLowerCase().includes('transparent');
            const thumbUrl = renderThumbnailDataUrl(bulkQueue[idx].imgObj, bulkQueue[idx].cropState, 76, 101, isTrans);
            if (thumbUrl) {
              bulkQueue[idx].previewUrl = thumbUrl;
              const thumbEl = card.querySelector('.bulk-item-thumb');
              if (thumbEl) thumbEl.src = bulkQueue[idx].previewUrl;
            }
          }
        });
      });

      card.querySelector('.bulk-input-tags').addEventListener('input', (e) => {
        bulkQueue[idx].tags = e.target.value;
      });

      card.querySelector('.bulk-item-thumb-wrap').addEventListener('click', () => {
        openImageEditorModal(bulkQueue[idx]);
      });

      card.querySelector('.btn-bulk-crop-edit').addEventListener('click', () => {
        openImageEditorModal(bulkQueue[idx]);
      });

      card.querySelector('.bulk-btn-remove').addEventListener('click', () => {
        bulkQueue.splice(idx, 1);
        renderBulkQueue();
      });

      bulkQueueList.appendChild(card);
    });
  }

  // --- Batch Toolbar Action Listeners ---
  if (btnBatchApplyAuthor && bulkBatchAuthorInput) {
    btnBatchApplyAuthor.addEventListener('click', () => {
      const val = bulkBatchAuthorInput.value.trim();
      if (!val) {
        alert('Please enter a Creator/Artist name to apply to all items.');
        return;
      }
      const parsed = extractAuthorFromUrl(val);
      const applyName = parsed.url ? parsed.name : val;
      const applyUrl = parsed.url || '';
      bulkQueue.forEach(item => {
        item.author = applyName;
        if (applyUrl) item.authorUrl = applyUrl;
      });
      if (parsed.url) {
        bulkBatchAuthorInput.value = applyName;
        showToast(`Extracted artist "${applyName}" and applied to all items!`);
      } else {
        showToast(`Applied author "${val}" to all ${bulkQueue.length} wallpapers!`);
      }
      renderBulkQueue();
    });
  }

  if (btnBatchApplyCategory) {
    btnBatchApplyCategory.addEventListener('click', () => {
      const activePills = document.querySelectorAll('#batch-category-pills .cat-pill.active');
      const selectedCats = Array.from(activePills).map(p => p.getAttribute('data-value'));
      if (selectedCats.length === 0) {
        alert('Please select at least one Category from the pills above to apply to all items.');
        return;
      }
      const val = selectedCats.join(', ');
      bulkQueue.forEach(item => {
        item.category = val;
        if (item.imgObj) {
          const thumbUrl = renderThumbnailDataUrl(item.imgObj, item.cropState, 76, 101, val.toLowerCase().includes('transparent'));
          if (thumbUrl) item.previewUrl = thumbUrl;
        }
      });
      renderBulkQueue();
      showToast(`Applied categories "${val}" to all ${bulkQueue.length} wallpapers!`);
    });
  }

  if (btnBatchApplyTags && bulkBatchTagsInput) {
    btnBatchApplyTags.addEventListener('click', () => {
      const val = bulkBatchTagsInput.value.trim();
      if (!val) {
        alert('Please enter tags to add to all items.');
        return;
      }
      bulkQueue.forEach(item => {
        if (!item.tags) {
          item.tags = val;
        } else {
          const currentTags = item.tags.split(',').map(t => t.trim());
          const newTags = val.split(',').map(t => t.trim());
          const merged = Array.from(new Set([...currentTags, ...newTags])).join(', ');
          item.tags = merged;
        }
      });
      renderBulkQueue();
      showToast(`Added tags to all ${bulkQueue.length} wallpapers!`);
    });
  }

  if (btnBatchAutofocalAll) {
    btnBatchAutofocalAll.addEventListener('click', () => {
      if (bulkQueue.length === 0) return;
      bulkQueue.forEach(item => {
        if (item.imgObj) {
          const offsets = computeFocalPointOffsets(item.imgObj, item.cropState.zoom || 1);
          item.cropState.offsetX = offsets.offsetX;
          item.cropState.offsetY = offsets.offsetY;
          const thumbUrl = renderThumbnailDataUrl(item.imgObj, item.cropState, 76, 101, item.category.toLowerCase().includes('transparent'));
          if (thumbUrl) item.previewUrl = thumbUrl;
        }
      });
      renderBulkQueue();
      showToast(`Auto-detected subject crops for all ${bulkQueue.length} wallpapers!`);
    });
  }

  if (btnBulkClearAll) {
    btnBulkClearAll.addEventListener('click', () => {
      if (bulkQueue.length === 0) return;
      if (confirm('Clear all wallpapers from the bulk queue?')) {
        bulkQueue = [];
        renderBulkQueue();
      }
    });
  }

  // --- Image Editor & Cropper Modal Logic ---
  function openImageEditorModal(item) {
    activeModalItem = item;
    if (!activeModalItem) return;

    if (editorModalHeading) {
      editorModalHeading.textContent = `Crop "${item.title}"`;
    }

    if (modalCropperCanvas) {
      modalCropperCanvas.width = FRAME_W;
      modalCropperCanvas.height = FRAME_H;
    }

    modalCropState = {
      zoom: (item.cropState && item.cropState.zoom) || 1,
      offsetX: (item.cropState && item.cropState.offsetX) || 0,
      offsetY: (item.cropState && item.cropState.offsetY) || 0,
      isDragging: false,
      startX: 0,
      startY: 0
    };

    if (modalCropZoomSlider) {
      modalCropZoomSlider.value = modalCropState.zoom;
    }
    if (modalZoomVal) {
      modalZoomVal.textContent = modalCropState.zoom.toFixed(1) + 'x';
    }

    if (modalOrigSpecs) {
      modalOrigSpecs.textContent = 'Loading specs...';
    }

    if (imageEditorModalBackdrop) {
      imageEditorModalBackdrop.style.display = 'flex';
      setTimeout(() => imageEditorModalBackdrop.classList.add('open'), 10);
    }

    drawCanvasLoading(modalCropperCanvas);

    loadQueueItemImage(item, (loadedImg, isCorsClean) => {
      if (activeModalItem !== item) return;
      if (modalOrigSpecs) {
        const sizeStr = item.file ? `${(item.file.size / 1024).toFixed(0)} KB` : (isCorsClean ? 'Direct URL' : 'Direct URL (Display Mode)');
        modalOrigSpecs.textContent = `${loadedImg.naturalWidth || loadedImg.width} × ${loadedImg.naturalHeight || loadedImg.height} px · ${sizeStr}`;
      }
      drawModalCropper();
    }, (err) => {
      if (activeModalItem !== item) return;
      if (modalOrigSpecs) modalOrigSpecs.textContent = 'Unavailable';
      drawCanvasError(modalCropperCanvas);
    });
  }

  function closeImageEditorModal() {
    if (!imageEditorModalBackdrop) return;
    imageEditorModalBackdrop.classList.remove('open');
    setTimeout(() => {
      imageEditorModalBackdrop.style.display = 'none';
      activeModalItem = null;
    }, 250);
  }

  function drawModalCropper() {
    if (!activeModalItem || !activeModalItem.imgObj || !modalCropperCanvas) return;
    const isTrans = activeModalItem.category && activeModalItem.category.toLowerCase().includes('transparent');
    renderCropCanvas(modalCropperCanvas, activeModalItem.imgObj, modalCropState, true, isTrans);
  }

  if (modalCropperCanvas) {
    modalCropperCanvas.addEventListener('mousedown', (e) => {
      modalCropState.isDragging = true;
      modalCropState.startX = e.clientX - modalCropState.offsetX;
      modalCropState.startY = e.clientY - modalCropState.offsetY;
    });

    window.addEventListener('mousemove', (e) => {
      if (!modalCropState.isDragging || !activeModalItem) return;
      modalCropState.offsetX = e.clientX - modalCropState.startX;
      modalCropState.offsetY = e.clientY - modalCropState.startY;
      drawModalCropper();
    });

    window.addEventListener('mouseup', () => {
      modalCropState.isDragging = false;
    });

    modalCropperCanvas.addEventListener('touchstart', (e) => {
      if (e.touches.length === 1) {
        modalCropState.isDragging = true;
        modalCropState.startX = e.touches[0].clientX - modalCropState.offsetX;
        modalCropState.startY = e.touches[0].clientY - modalCropState.offsetY;
      }
    });

    window.addEventListener('touchmove', (e) => {
      if (!modalCropState.isDragging || !activeModalItem || e.touches.length !== 1) return;
      modalCropState.offsetX = e.touches[0].clientX - modalCropState.startX;
      modalCropState.offsetY = e.touches[0].clientY - modalCropState.startY;
      drawModalCropper();
    });

    window.addEventListener('touchend', () => {
      modalCropState.isDragging = false;
    });
  }

  if (modalCropZoomSlider) {
    modalCropZoomSlider.addEventListener('input', (e) => {
      modalCropState.zoom = parseFloat(e.target.value);
      if (modalZoomVal) modalZoomVal.textContent = modalCropState.zoom.toFixed(1) + 'x';
      drawModalCropper();
    });
  }

  if (btnModalAutoFocal) {
    btnModalAutoFocal.addEventListener('click', (e) => {
      e.preventDefault();
      if (!activeModalItem || !activeModalItem.imgObj) return;
      const offsets = computeFocalPointOffsets(activeModalItem.imgObj, modalCropState.zoom);
      modalCropState.offsetX = offsets.offsetX;
      modalCropState.offsetY = offsets.offsetY;
      drawModalCropper();
    });
  }

  if (btnModalCenterFit) {
    btnModalCenterFit.addEventListener('click', (e) => {
      e.preventDefault();
      if (!activeModalItem || !activeModalItem.imgObj) return;
      modalCropState.zoom = 1;
      if (modalCropZoomSlider) modalCropZoomSlider.value = 1;
      if (modalZoomVal) modalZoomVal.textContent = '1.0x';

      const imgW = activeModalItem.imgObj.naturalWidth || activeModalItem.imgObj.width || 1200;
      const imgH = activeModalItem.imgObj.naturalHeight || activeModalItem.imgObj.height || 1600;
      const baseScale = Math.max(FRAME_W / imgW, FRAME_H / imgH);
      const scaledW = imgW * baseScale;
      const scaledH = imgH * baseScale;

      modalCropState.offsetX = (FRAME_W - scaledW) / 2;
      modalCropState.offsetY = (FRAME_H - scaledH) / 2;
      drawModalCropper();
    });
  }

  if (btnSaveEditorModal) {
    btnSaveEditorModal.addEventListener('click', () => {
      if (!activeModalItem || !activeModalItem.imgObj) return;
      activeModalItem.cropState = {
        zoom: modalCropState.zoom,
        offsetX: modalCropState.offsetX,
        offsetY: modalCropState.offsetY,
        isCustom: true
      };

      const isTrans = activeModalItem.category && activeModalItem.category.toLowerCase().includes('transparent');
      const thumbUrl = renderThumbnailDataUrl(activeModalItem.imgObj, activeModalItem.cropState, 76, 101, isTrans);
      if (thumbUrl) {
        activeModalItem.previewUrl = thumbUrl;
      }

      renderBulkQueue();
      showToast(`Updated 3:4 crop for "${activeModalItem.title}"!`);
      closeImageEditorModal();
    });
  }

  if (btnCloseEditorModal) btnCloseEditorModal.addEventListener('click', closeImageEditorModal);
  if (btnCancelEditorModal) btnCancelEditorModal.addEventListener('click', closeImageEditorModal);
  if (imageEditorModalBackdrop) {
    imageEditorModalBackdrop.addEventListener('click', (e) => {
      if (e.target === imageEditorModalBackdrop) closeImageEditorModal();
    });
  }

  // --- Bulk Submit All Handler ---
  if (btnSubmitBulkAll) {
    btnSubmitBulkAll.addEventListener('click', async () => {
      if (bulkQueue.length === 0) return;

      if (subBulkAgree && !subBulkAgree.checked) {
        alert('Please check the Community Agreement box to proceed with batch submission.');
        subBulkAgree.scrollIntoView({ behavior: 'smooth', block: 'center' });
        return;
      }

      if (serviceActive()) {
        btnSubmitBulkAll.disabled = true;
        btnSubmitBulkAll.textContent = `Preparing ${bulkQueue.length} wallpapers... ⏳`;
        const entries = [];
        for (let i = 0; i < bulkQueue.length; i++) {
          const item = bulkQueue[i];
          const fileName = item.fileName || (item.file && item.file.name) || `wallpaper_${i + 1}.jpg`;
          const isTrans = item.category && item.category.toLowerCase().includes('transparent');
          let authorName = item.author && item.author.trim() ? item.author.trim() : 'Community';
          let authorUrl = item.authorUrl || '';
          const parsedAuth = extractAuthorFromUrl(authorName);
          if (parsedAuth.url) { authorName = parsedAuth.name; if (!authorUrl) authorUrl = parsedAuth.url; }
          const entry = { title: item.title, author: authorName, authorUrl, category: item.category || 'Art', tags: item.tags || '', fileName };
          try {
            if (item.file) {
              entry.blob = item.imgObj ? ((await renderExportBlob(item.imgObj, item.cropState, item.file.type, fileName, isTrans)) || item.file) : item.file;
            } else if (item.url) {
              entry.imageUrl = item.url;
              if (item.imgObj && item.cropState && item.cropState.isCustom) {
                const blob = await renderExportBlob(item.imgObj, item.cropState, 'image/jpeg', fileName, isTrans);
                if (blob) entry.blob = blob;
              }
            }
          } catch (prepErr) {
            console.log('Could not export the crop; sending the original.', prepErr);
          }
          entries.push(entry);
        }
        btnSubmitBulkAll.textContent = `Uploading ${entries.length} wallpapers... ⏳`;
        const ok = await sendToSubmitService(entries, subBulkAgree ? subBulkAgree.checked : true);
        btnSubmitBulkAll.disabled = false;
        if (ok) {
          bulkQueue = [];
          renderBulkQueue();
        } else {
          btnSubmitBulkAll.textContent = `Submit All (${bulkQueue.length}) Wallpapers →`;
        }
        return;
      }

      btnSubmitBulkAll.disabled = true;
      btnSubmitBulkAll.textContent = `Uploading batch (0 of ${bulkQueue.length})... ⏳`;

      const processedItems = [];
      const failedItems = [];

      let completedCount = 0;
      const processSingleItem = async (item, i) => {
        const fileName = item.fileName || (item.file && item.file.name) || `screensaver_${i + 1}.jpg`;
        const isTrans = item.category && item.category.toLowerCase().includes('transparent');

        let imageUrl = item.url || '';

        // If it's a file, render high-res 1860x2480 3:4 cropped blob and upload
        if (!imageUrl && item.file) {
          let fileToUpload = item.file;
          if (item.imgObj) {
            const croppedBlob = await renderExportBlob(item.imgObj, item.cropState, item.file.type, fileName, isTrans);
            if (croppedBlob) {
              fileToUpload = croppedBlob;
            }
          }
          imageUrl = await uploadImageFile(fileToUpload, fileName);
        } else if (imageUrl && item.imgObj && item.cropState && item.cropState.isCustom) {
          // If it's a URL with custom crop and CORS allows blob export:
          try {
            const croppedBlob = await renderExportBlob(item.imgObj, item.cropState, 'image/jpeg', fileName, isTrans);
            if (croppedBlob) {
              const uploadedUrl = await uploadImageFile(croppedBlob, fileName);
              if (uploadedUrl) {
                imageUrl = uploadedUrl;
              }
            }
          } catch (urlCropErr) {
            console.log('Using original image URL fallback:', urlCropErr);
          }
        }

        completedCount++;
        if (btnSubmitBulkAll) {
          btnSubmitBulkAll.textContent = `Processed ${completedCount} of ${bulkQueue.length} wallpapers... ⏳`;
        }

        if (!imageUrl) {
          imageUrl = `[Uploaded File: ${fileName}]`;
          failedItems.push(item);
        }

        let authorVal = item.author && item.author.trim() ? item.author.trim() : 'Community';
        let authorUrl = item.authorUrl || '';
        const parsedAuth = extractAuthorFromUrl(authorVal);
        if (parsedAuth.url) {
          authorVal = parsedAuth.name;
          if (!authorUrl) authorUrl = parsedAuth.url;
        }

        return {
          index: i,
          title: item.title,
          author: authorVal,
          authorUrl: authorUrl,
          category: item.category || 'General',
          tags: item.tags && item.tags.trim() ? item.tags.trim() : '',
          fileName: fileName,
          imageUrl: imageUrl,
          cropState: item.cropState,
          fileSizeKb: item.file ? (item.file.size / 1024).toFixed(0) : 'Direct URL'
        };
      };

      const results = await Promise.all(bulkQueue.map((item, idx) => processSingleItem(item, idx)));
      results.sort((a, b) => a.index - b.index);
      processedItems.push(...results);

      if (failedItems.length > 0) {
        // Try copying the first failed image to clipboard so the user can easily paste it
        let copied = false;
        try {
          if (navigator.clipboard && window.ClipboardItem && failedItems[0].file) {
            await navigator.clipboard.write([
              new ClipboardItem({ [failedItems[0].file.type || 'image/jpeg']: failedItems[0].file })
            ]);
            copied = true;
          }
        } catch (clipErr) {
          console.log('Clipboard copy note:', clipErr);
        }
        if (copied) {
          alert(`Note: ${failedItems.length} wallpaper(s) could not be uploaded to the CDN automatically. The first one has been copied to your clipboard—you can attach/paste it directly in the GitHub issue comment box!`);
        } else {
          alert(`Note: ${failedItems.length} wallpaper(s) could not be uploaded to the CDN automatically (your browser or ad-blocker may restrict third-party image hosts). Please attach the images directly in the GitHub issue!`);
        }
      }

      btnSubmitBulkAll.textContent = `Preparing GitHub submission... ⏳`;

      // Build single unified issue body
      let issueTitle = '';
      const bodyLines = [];

      if (processedItems.length === 1) {
        const item = processedItems[0];
        const authLine = item.authorUrl ? `[${item.author}](${item.authorUrl})` : item.author;
        issueTitle = encodeURIComponent(`Screensaver Submission: ${item.title}`);
        bodyLines.push(
          `### Screensaver Submission`,
          ``,
          `**Title:** ${item.title}`,
          `**Author:** ${authLine}`,
          `**Category:** ${item.category}`,
          `**Filename:** ${item.fileName}`
        );
        if (item.cropState && item.cropState.isCustom) {
          bodyLines.push(`**Crop:** Custom 3:4 (Zoom: ${item.cropState.zoom.toFixed(2)}x, Offset: ${Math.round(item.cropState.offsetX)}, ${Math.round(item.cropState.offsetY)})`);
        }
        if (item.tags) bodyLines.push(`**Tags:** ${item.tags}`);
        bodyLines.push(`**Image:** ${item.imageUrl}`);
        if (item.imageUrl && item.imageUrl.startsWith('http')) {
          bodyLines.push(``, `### Image Preview`, `![${item.title}](${item.imageUrl})`);
        }
        bodyLines.push(
          ``,
          `**Specs:** 3:4 E-Ink optimized (${item.fileSizeKb} KB)`,
          ``,
          `---`,
          `*Submitted via Storefront Screensaver Catalog Site*`
        );
      } else {
        const titlesSample = processedItems.map(p => p.title).slice(0, 3).join(', ');
        const extraCount = processedItems.length > 3 ? ` +${processedItems.length - 3} more` : '';
        issueTitle = encodeURIComponent(`Batch Screensaver Submission: ${processedItems.length} Wallpapers (${titlesSample}${extraCount})`);

        bodyLines.push(
          `### Batch Screensaver Submission (${processedItems.length} Wallpapers)`,
          ``,
          `The following ${processedItems.length} screensaver wallpapers are submitted as a batch. Automated PRs will be created for each image:`,
          ``
        );

        processedItems.forEach((item, idx) => {
          const authLine = item.authorUrl ? `[${item.author}](${item.authorUrl})` : item.author;
          bodyLines.push(
            `---`,
            ``,
            `#### Wallpaper ${idx + 1}: ${item.title}`,
            `- **Title:** ${item.title}`,
            `- **Author:** ${authLine}`,
            `- **Category:** ${item.category}`,
            `- **Filename:** ${item.fileName}`
          );
          if (item.cropState && item.cropState.isCustom) {
            bodyLines.push(`- **Crop:** Custom 3:4 (Zoom: ${item.cropState.zoom.toFixed(2)}x, Offset: ${Math.round(item.cropState.offsetX)}, ${Math.round(item.cropState.offsetY)})`);
          }
          if (item.tags) bodyLines.push(`- **Tags:** ${item.tags}`);
          bodyLines.push(`- **Image:** ${item.imageUrl}`);
          if (item.imageUrl && item.imageUrl.startsWith('http')) {
            bodyLines.push(``, `![${item.title}](${item.imageUrl})`);
          } else {
            bodyLines.push(
              ``,
              `> 📸 *Please paste or attach image for **${item.title}** below (Ctrl+V / Cmd+V or paste image URL)*`
            );
          }
          bodyLines.push(``);
        });

        bodyLines.push(
          `---`,
          `*Submitted via Storefront Screensaver Catalog Site (Batch Upload of ${processedItems.length} Wallpapers)*`
        );
      }

      const issueBody = encodeURIComponent(bodyLines.join('\n'));
      const repoUrl = 'https://github.com/ultimatejimmy/storefront-screensavers';
      const githubIssueUrl = `${repoUrl}/issues/new?title=${issueTitle}&body=${issueBody}`;

      let newTab = null;
      try {
        newTab = window.open(githubIssueUrl, '_blank');
      } catch (e) {
        newTab = null;
      }

      btnSubmitBulkAll.disabled = false;
      btnSubmitBulkAll.textContent = `Submit All (${bulkQueue.length}) Wallpapers →`;

      if (!newTab || newTab.closed || typeof newTab.closed === 'undefined') {
        let fallbackLink = document.getElementById('bulk-popup-fallback');
        if (!fallbackLink) {
          fallbackLink = document.createElement('a');
          fallbackLink.id = 'bulk-popup-fallback';
          fallbackLink.className = 'btn-primary';
          fallbackLink.style.display = 'block';
          fallbackLink.style.textAlign = 'center';
          fallbackLink.style.margin = '1rem 0';
          fallbackLink.style.padding = '0.75rem';
          fallbackLink.target = '_blank';
          btnSubmitBulkAll.parentNode.insertBefore(fallbackLink, btnSubmitBulkAll.nextSibling);
        }
        fallbackLink.href = githubIssueUrl;
        fallbackLink.textContent = `⚠️ Popup blocked? Click here to Open GitHub Issue (${bulkQueue.length} Wallpapers) 🚀`;
        fallbackLink.scrollIntoView({ behavior: 'smooth', block: 'center' });
        showToast('Popup was blocked by your browser! Click the button below to proceed.');
      } else {
        showToast(`Opened 1 GitHub issue tab with all ${bulkQueue.length} wallpapers! Click "Submit new issue" to finish.`);
      }
    });
  }

  // --- Toast Notification Helper ---
  function showToast(message) {
    let toast = document.getElementById('catalog-toast');
    if (!toast) {
      toast = document.createElement('div');
      toast.id = 'catalog-toast';
      toast.className = 'toast-notice';
      document.body.appendChild(toast);
    }
    toast.textContent = message;
    toast.classList.add('show');
    setTimeout(() => {
      toast.classList.remove('show');
    }, 2800);
  }

  // --- Scroll to Card from URL Hash ---
  function scrollToCardFromHash() {
    if (!window.location.hash) return;
    const rawHash = window.location.hash.replace(/^#/, '');
    const targetId = rawHash.startsWith('item-') ? rawHash : `item-${rawHash}`;
    const targetEl = document.getElementById(targetId);
    if (targetEl) {
      setTimeout(() => {
        targetEl.scrollIntoView({ behavior: 'smooth', block: 'center' });
        targetEl.classList.add('card-highlight');
        setTimeout(() => targetEl.classList.remove('card-highlight'), 3000);
      }, 300);
    }
  }
  window.addEventListener('hashchange', scrollToCardFromHash);

  const drawerBackdrop = document.getElementById('suggest-drawer-backdrop');
  const suggestDrawer = document.getElementById('suggest-drawer');
  const drawerHeadingTitle = document.getElementById('drawer-heading-title');
  const btnCloseSuggest = document.getElementById('btn-close-suggest');
  const suggestForm = document.getElementById('suggest-form');
  const suggestTypeSelect = document.getElementById('suggest-type');
  const drawerTabBtns = document.querySelectorAll('#drawer-action-tabs .drawer-tab-btn');
  const groupSuggestUrl = document.getElementById('group-suggest-url');
  const groupDmcaFields = document.getElementById('group-dmca-fields');
  const groupIssueFields = document.getElementById('group-issue-fields');
  const groupMetadataFields = document.getElementById('group-metadata-fields');
  const labelSuggestReason = document.getElementById('label-suggest-reason');
  const btnSubmitSuggest = document.getElementById('btn-submit-suggest');

  // Category & Tag state for drawer
  let drawerOriginalCategories = [];
  let drawerSelectedCategories = new Set();
  let drawerOriginalTags = [];
  let drawerActiveTags = [];
  let drawerRemovedTags = new Set();

  const drawerCatDiffBadge = document.getElementById('drawer-cat-diff-badge');
  const drawerTagDiffBadge = document.getElementById('drawer-tag-diff-badge');
  const drawerCustomCatInput = document.getElementById('drawer-custom-cat-input');
  const btnDrawerAddCustomCat = document.getElementById('btn-drawer-add-custom-cat');
  const drawerTagsChips = document.getElementById('drawer-tags-chips');
  const drawerRemovedTagsContainer = document.getElementById('drawer-removed-tags-container');
  const drawerRemovedTagsList = document.getElementById('drawer-removed-tags-list');
  const drawerAddTagInput = document.getElementById('drawer-add-tag-input');
  const btnDrawerAddTag = document.getElementById('btn-drawer-add-tag');
  const drawerIssueTypePills = document.querySelectorAll('#drawer-issue-type-pills .cat-pill');
  const suggestIssueTypeInput = document.getElementById('suggest-issue-type');

  function renderDrawerCategories() {
    const pills = document.querySelectorAll('#drawer-category-pills .cat-pill');
    pills.forEach(pill => {
      const val = pill.getAttribute('data-value');
      if (drawerSelectedCategories.has(val)) {
        pill.classList.add('active');
      } else {
        pill.classList.remove('active');
      }
    });

    if (drawerCatDiffBadge) {
      const origSet = new Set(drawerOriginalCategories);
      const added = [...drawerSelectedCategories].filter(c => !origSet.has(c));
      const removed = drawerOriginalCategories.filter(c => !drawerSelectedCategories.has(c));
      if (added.length > 0 || removed.length > 0) {
        let diffs = [];
        if (added.length > 0) diffs.push(`+${added.length} added`);
        if (removed.length > 0) diffs.push(`-${removed.length} removed`);
        drawerCatDiffBadge.textContent = diffs.join(', ');
        drawerCatDiffBadge.style.color = 'var(--accent-green)';
      } else {
        drawerCatDiffBadge.textContent = `${drawerSelectedCategories.size} selected`;
        drawerCatDiffBadge.style.color = 'var(--text-muted)';
      }
    }
  }

  function addDrawerCategory(catName) {
    if (!catName || !catName.trim()) return;
    const clean = catName.trim();
    const existingPill = document.querySelector(`#drawer-category-pills .cat-pill[data-value="${clean}"]`);
    if (existingPill) {
      drawerSelectedCategories.add(clean);
    } else {
      const pillsContainer = document.getElementById('drawer-category-pills');
      if (pillsContainer) {
        const newPill = document.createElement('button');
        newPill.type = 'button';
        newPill.className = 'tag-btn cat-pill active';
        newPill.setAttribute('data-value', clean);
        newPill.textContent = clean;
        newPill.addEventListener('click', () => {
          if (drawerSelectedCategories.has(clean)) {
            drawerSelectedCategories.delete(clean);
          } else {
            drawerSelectedCategories.add(clean);
          }
          renderDrawerCategories();
        });
        pillsContainer.appendChild(newPill);
      }
      drawerSelectedCategories.add(clean);
    }
    renderDrawerCategories();
  }

  // Category pill click handler
  const initialDrawerCatPills = document.querySelectorAll('#drawer-category-pills .cat-pill');
  initialDrawerCatPills.forEach(pill => {
    pill.addEventListener('click', () => {
      const val = pill.getAttribute('data-value');
      if (drawerSelectedCategories.has(val)) {
        drawerSelectedCategories.delete(val);
      } else {
        drawerSelectedCategories.add(val);
      }
      renderDrawerCategories();
    });
  });

  if (btnDrawerAddCustomCat && drawerCustomCatInput) {
    const handleAddCustomCategory = () => {
      const val = drawerCustomCatInput.value.trim();
      if (val) {
        addDrawerCategory(val);
        drawerCustomCatInput.value = '';
      }
    };
    btnDrawerAddCustomCat.addEventListener('click', handleAddCustomCategory);
    drawerCustomCatInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        handleAddCustomCategory();
      }
    });
  }

  function renderDrawerTags() {
    if (!drawerTagsChips) return;
    drawerTagsChips.innerHTML = '';

    if (drawerActiveTags.length === 0) {
      drawerTagsChips.innerHTML = '<span style="font-size: 0.75rem; color: var(--text-muted); font-style: italic;">No tags. Type below to add keywords.</span>';
    } else {
      const origSet = new Set(drawerOriginalTags);
      drawerActiveTags.forEach(tag => {
        const chip = document.createElement('span');
        const isNew = !origSet.has(tag);
        chip.className = 'drawer-tag-chip' + (isNew ? ' is-new' : '');
        chip.innerHTML = `
          <span>#${tag}</span>
          <button type="button" class="btn-remove-tag" title="Remove tag" data-tag="${tag}">✕</button>
        `;
        const btnRemove = chip.querySelector('.btn-remove-tag');
        btnRemove.addEventListener('click', (e) => {
          e.stopPropagation();
          removeDrawerTag(tag);
        });
        drawerTagsChips.appendChild(chip);
      });
    }

    if (drawerRemovedTagsContainer && drawerRemovedTagsList) {
      drawerRemovedTagsList.innerHTML = '';
      if (drawerRemovedTags.size > 0) {
        drawerRemovedTagsContainer.style.display = 'block';
        drawerRemovedTags.forEach(tag => {
          const removedBadge = document.createElement('span');
          removedBadge.className = 'drawer-tag-removed';
          removedBadge.innerHTML = `
            <span>#${tag}</span>
            <button type="button" class="btn-restore-tag" title="Undo removal" data-tag="${tag}">↩ Undo</button>
          `;
          const btnRestore = removedBadge.querySelector('.btn-restore-tag');
          btnRestore.addEventListener('click', (e) => {
            e.stopPropagation();
            restoreDrawerTag(tag);
          });
          drawerRemovedTagsList.appendChild(removedBadge);
        });
      } else {
        drawerRemovedTagsContainer.style.display = 'none';
      }
    }

    if (drawerTagDiffBadge) {
      const origSet = new Set(drawerOriginalTags);
      const added = drawerActiveTags.filter(t => !origSet.has(t));
      const removed = [...drawerRemovedTags];
      if (added.length > 0 || removed.length > 0) {
        let diffs = [];
        if (added.length > 0) diffs.push(`+${added.length} added`);
        if (removed.length > 0) diffs.push(`-${removed.length} removed`);
        drawerTagDiffBadge.textContent = diffs.join(', ');
        drawerTagDiffBadge.style.color = 'var(--accent-green)';
      } else {
        drawerTagDiffBadge.textContent = `${drawerActiveTags.length} tags`;
        drawerTagDiffBadge.style.color = 'var(--text-muted)';
      }
    }
  }

  function removeDrawerTag(tag) {
    const idx = drawerActiveTags.indexOf(tag);
    if (idx !== -1) {
      drawerActiveTags.splice(idx, 1);
    }
    if (drawerOriginalTags.includes(tag)) {
      drawerRemovedTags.add(tag);
    }
    renderDrawerTags();
  }

  function restoreDrawerTag(tag) {
    drawerRemovedTags.delete(tag);
    if (!drawerActiveTags.includes(tag)) {
      drawerActiveTags.push(tag);
    }
    renderDrawerTags();
  }

  function addDrawerTag(tag) {
    if (!tag) return;
    const trimmed = tag.trim().replace(/^#+/, '').toLowerCase();
    if (!trimmed) return;
    if (drawerRemovedTags.has(trimmed)) {
      drawerRemovedTags.delete(trimmed);
    }
    if (!drawerActiveTags.includes(trimmed)) {
      drawerActiveTags.push(trimmed);
    }
    renderDrawerTags();
  }

  if (btnDrawerAddTag && drawerAddTagInput) {
    const handleAddTagsFromInput = () => {
      const raw = drawerAddTagInput.value.trim();
      if (!raw) return;
      const parts = raw.split(/[,;\s]+/).filter(Boolean);
      parts.forEach(t => addDrawerTag(t));
      drawerAddTagInput.value = '';
    };

    btnDrawerAddTag.addEventListener('click', handleAddTagsFromInput);

    drawerAddTagInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ',') {
        e.preventDefault();
        handleAddTagsFromInput();
      }
    });
  }

  // Issue Type selector
  drawerIssueTypePills.forEach(pill => {
    pill.addEventListener('click', () => {
      drawerIssueTypePills.forEach(p => p.classList.remove('active'));
      pill.classList.add('active');
      if (suggestIssueTypeInput) {
        suggestIssueTypeInput.value = pill.getAttribute('data-value');
      }
    });
  });

  function setDrawerTab(type) {
    if (suggestTypeSelect) {
      suggestTypeSelect.value = type;
    }
    drawerTabBtns.forEach(btn => {
      if (btn.getAttribute('data-type') === type) {
        btn.classList.add('active');
      } else {
        btn.classList.remove('active');
      }
    });

    if (drawerHeadingTitle) {
      if (type === 'dmca') {
        drawerHeadingTitle.textContent = '🛡️ File DMCA Takedown Notice';
      } else if (type === 'replacement') {
        drawerHeadingTitle.textContent = '🖼️ Suggest Replacement Image';
      } else if (type === 'issue') {
        drawerHeadingTitle.textContent = '⚠️ Report Issue/Quality Problem';
      } else {
        drawerHeadingTitle.textContent = '✏️ Suggest a Change';
      }
    }

    updateDrawerFormState();
  }

  drawerTabBtns.forEach(btn => {
    btn.addEventListener('click', () => {
      const type = btn.getAttribute('data-type');
      setDrawerTab(type);
    });
  });

  function updateDrawerFormState() {
    if (!suggestTypeSelect) return;
    const type = suggestTypeSelect.value;
    const isDmca = (type === 'dmca');
    const isReplacement = (type === 'replacement');
    const isIssue = (type === 'issue');

    if (groupDmcaFields) {
      groupDmcaFields.style.display = isDmca ? 'block' : 'none';
    }
    if (groupIssueFields) {
      groupIssueFields.style.display = isIssue ? 'block' : 'none';
    }
    if (groupMetadataFields) {
      groupMetadataFields.style.display = (isDmca || isIssue) ? 'none' : 'block';
    }
    if (groupSuggestUrl) {
      groupSuggestUrl.style.display = isReplacement ? 'block' : 'none';
    }
    if (labelSuggestReason) {
      if (isDmca) {
        labelSuggestReason.textContent = 'Infringement Description & Ownership Details';
      } else if (isIssue) {
        labelSuggestReason.textContent = 'Problem Details & Description';
      } else {
        labelSuggestReason.textContent = 'Reason / Additional Notes';
      }
    }
    const suggestReasonInput = document.getElementById('suggest-reason');
    if (suggestReasonInput) {
      if (isIssue) {
        suggestReasonInput.placeholder = 'Describe the visual defect, contrast problem, or error in detail...';
      } else if (isDmca) {
        suggestReasonInput.placeholder = 'Provide copyright ownership information and details of unauthorized use...';
      } else {
        suggestReasonInput.placeholder = 'Explain the proposed metadata or artwork changes...';
      }
    }
    if (btnSubmitSuggest) {
      if (isDmca) {
        btnSubmitSuggest.textContent = 'Submit DMCA Notice on GitHub →';
      } else if (isIssue) {
        btnSubmitSuggest.textContent = 'Report Issue on GitHub →';
      } else {
        btnSubmitSuggest.textContent = 'Submit Suggestion on GitHub →';
      }
    }
  }

  function openSuggestDrawer(item, defaultType = 'metadata') {
    if (!suggestDrawer || !drawerBackdrop) return;

    document.getElementById('suggest-item-id').value = item.id || '';
    document.getElementById('suggest-target-img').src = item.thumbnailUrl || '';
    document.getElementById('suggest-target-title').textContent = item.title || 'Wallpaper';
    document.getElementById('suggest-target-author').innerHTML = `by ${formatAuthorDisplay(item.author, item.authorUrl)}`;

    setDrawerTab(defaultType);

    document.getElementById('suggest-title').value = item.title || '';
    document.getElementById('suggest-author').value = (extractAuthorFromUrl(item.author || '').name || item.author || '');

    // Initialize Categories
    let rawCats = [];
    if (Array.isArray(item.category)) {
      rawCats = item.category.map(c => String(c).trim());
    } else if (typeof item.category === 'string') {
      rawCats = item.category.split(',').map(c => c.trim()).filter(Boolean);
    }
    drawerOriginalCategories = [...rawCats];
    drawerSelectedCategories = new Set(rawCats);
    renderDrawerCategories();

    // Initialize Tags
    let rawTags = [];
    if (Array.isArray(item.tags)) {
      rawTags = item.tags.map(t => String(t).trim().toLowerCase());
    } else if (typeof item.tags === 'string') {
      rawTags = item.tags.split(',').map(t => t.trim().toLowerCase()).filter(Boolean);
    }
    drawerOriginalTags = [...rawTags];
    drawerActiveTags = [...rawTags];
    drawerRemovedTags = new Set();
    renderDrawerTags();

    // Reset Custom Inputs
    if (drawerCustomCatInput) drawerCustomCatInput.value = '';
    if (drawerAddTagInput) drawerAddTagInput.value = '';

    document.getElementById('suggest-reason').value = '';

    const dmcaOwnerEl = document.getElementById('dmca-owner');
    if (dmcaOwnerEl) dmcaOwnerEl.value = '';
    const dmcaProofEl = document.getElementById('dmca-proof');
    if (dmcaProofEl) dmcaProofEl.value = '';

    // Reset replacement file upload state
    resetReplaceFileState();

    suggestDrawer.classList.add('open');
    drawerBackdrop.classList.add('open');
  }

  function closeSuggestDrawer() {
    if (!suggestDrawer || !drawerBackdrop) return;
    suggestDrawer.classList.remove('open');
    drawerBackdrop.classList.remove('open');
    resetReplaceFileState();
  }

  // Replacement File Upload Handler
  const replaceDropzone = document.getElementById('replace-dropzone');
  const replaceFileInput = document.getElementById('replace-file-input');
  const replacePrompt = document.getElementById('replace-dropzone-prompt');
  const replacePreview = document.getElementById('replace-dropzone-preview');
  const replacePreviewImg = document.getElementById('replace-preview-img');
  const replacePreviewName = document.getElementById('replace-preview-name');
  const replacePreviewMeta = document.getElementById('replace-preview-meta');
  const btnRemoveReplaceFile = document.getElementById('btn-remove-replace-file');

  let replaceSelectedFile = null;
  let replaceSelectedMeta = '';

  function resetReplaceFileState() {
    replaceSelectedFile = null;
    replaceSelectedMeta = '';
    if (replaceFileInput) replaceFileInput.value = '';
    if (replacePreviewImg) replacePreviewImg.src = '';
    if (replacePrompt) replacePrompt.style.display = 'flex';
    if (replacePreview) replacePreview.style.display = 'none';
    const suggestUrlInput = document.getElementById('suggest-url');
    if (suggestUrlInput) suggestUrlInput.value = '';
  }

  if (replaceDropzone && replaceFileInput) {
    replaceDropzone.addEventListener('click', (e) => {
      if (e.target !== btnRemoveReplaceFile && !e.target.closest('#btn-remove-replace-file')) {
        replaceFileInput.click();
      }
    });

    replaceFileInput.addEventListener('change', (e) => {
      const file = e.target.files[0];
      if (file) handleReplaceFile(file);
    });

    replaceDropzone.addEventListener('dragover', (e) => {
      e.preventDefault();
      replaceDropzone.classList.add('dragover');
    });

    replaceDropzone.addEventListener('dragleave', () => {
      replaceDropzone.classList.remove('dragover');
    });

    replaceDropzone.addEventListener('drop', (e) => {
      e.preventDefault();
      replaceDropzone.classList.remove('dragover');
      const file = e.dataTransfer.files[0];
      if (file) handleReplaceFile(file);
    });
  }

  if (btnRemoveReplaceFile) {
    btnRemoveReplaceFile.addEventListener('click', (e) => {
      e.stopPropagation();
      resetReplaceFileState();
    });
  }

  function handleReplaceFile(file) {
    const check = isValidImageFile(file);
    if (!check.valid) {
      alert(check.error);
      return;
    }

    replaceSelectedFile = file;
    const reader = new FileReader();
    reader.onload = (e) => {
      if (replacePreviewImg) replacePreviewImg.src = e.target.result;
      const img = new Image();
      img.onload = () => {
        if (img.width < 200 || img.height < 200) {
          alert(`Image dimensions (${img.width}×${img.height} px) are too small for an e-reader screensaver. Minimum resolution is 200×200 px.`);
          replaceSelectedFile = null;
          return;
        }
        const kb = (file.size / 1024).toFixed(0);
        replaceSelectedMeta = `${img.width} × ${img.height} px · ${kb} KB`;
        if (replacePreviewName) replacePreviewName.textContent = file.name;
        if (replacePreviewMeta) replacePreviewMeta.textContent = replaceSelectedMeta;
        if (replacePrompt) replacePrompt.style.display = 'none';
        if (replacePreview) replacePreview.style.display = 'flex';
      };
      img.onerror = () => {
        alert('Failed to decode replacement image data. The file appears to be corrupted or invalid.');
        replaceSelectedFile = null;
      };
      img.src = e.target.result;
    };
    reader.readAsDataURL(file);
  }

  if (btnCloseSuggest) btnCloseSuggest.addEventListener('click', closeSuggestDrawer);
  if (drawerBackdrop) drawerBackdrop.addEventListener('click', closeSuggestDrawer);
  if (suggestTypeSelect) suggestTypeSelect.addEventListener('change', updateDrawerFormState);

  if (suggestForm) {
    suggestForm.addEventListener('submit', async (e) => {
      e.preventDefault();
      const itemId = document.getElementById('suggest-item-id').value;
      const targetTitle = document.getElementById('suggest-target-title').textContent;
      const type = suggestTypeSelect ? suggestTypeSelect.value : 'metadata';
      const isDmca = (type === 'dmca');
      const isReplacement = (type === 'replacement');
      const isIssue = (type === 'issue');

      const typeLabels = {
        metadata: 'Metadata Correction',
        replacement: 'Replacement Image',
        dmca: 'DMCA/Copyright Infringement Notice',
        issue: 'Quality/Defect Report'
      };

      let issueTitle;
      let issueLabel;
      if (isDmca) {
        issueTitle = encodeURIComponent(`DMCA Takedown Notice: [${itemId}] ${targetTitle}`);
        issueLabel = 'dmca-takedown';
      } else if (isIssue) {
        issueTitle = encodeURIComponent(`Quality/Issue Report: [${itemId}] ${targetTitle}`);
        issueLabel = 'suggest-change';
      } else {
        issueTitle = encodeURIComponent(`Change Suggestion: [${itemId}] ${targetTitle}`);
        issueLabel = 'suggest-change';
      }

      let replacementImageUrl = '';
      let replaceFileName = '';
      if (isReplacement) {
        const enteredUrl = document.getElementById('suggest-url') ? document.getElementById('suggest-url').value.trim() : '';
        if (replaceSelectedFile) {
          replaceFileName = replaceSelectedFile.name || 'replacement.jpg';
          if (btnSubmitSuggest) {
            btnSubmitSuggest.disabled = true;
            btnSubmitSuggest.textContent = 'Uploading replacement image... ⏳';
          }
          const uploadedUrl = await uploadImageFile(replaceSelectedFile, replaceFileName);
          replacementImageUrl = uploadedUrl || `[Uploaded Image: ${replaceFileName}]`;
          if (btnSubmitSuggest) {
            btnSubmitSuggest.disabled = false;
            btnSubmitSuggest.textContent = 'Submit Suggestion on GitHub →';
          }
        } else if (enteredUrl) {
          replacementImageUrl = enteredUrl;
          replaceFileName = enteredUrl.split('/').pop().split('?')[0] || 'replacement.jpg';
        } else {
          alert('Please upload an image file or enter an image URL for the replacement.');
          return;
        }
      }

      const bodyLines = [
        isDmca ? `### DMCA/Copyright Infringement Notice` : (isIssue ? `### Wallpaper Quality / Defect Report` : `### Catalog Change Suggestion`),
        ``,
        `**Target Item ID:** \`${itemId}\``,
        `**Target Title:** ${targetTitle}`,
        `**Report/Change Type:** ${typeLabels[type] || type}`,
        ``,
      ];

      if (isDmca) {
        const dmcaOwner = document.getElementById('dmca-owner') ? document.getElementById('dmca-owner').value.trim() : '';
        const dmcaProof = document.getElementById('dmca-proof') ? document.getElementById('dmca-proof').value.trim() : '';
        const reason = document.getElementById('suggest-reason').value;

        bodyLines.push(
          `**Copyright Owner/Authorized Representative:** ${dmcaOwner || 'Not specified'}`,
          `**Proof of Ownership/Original Source:** ${dmcaProof || 'Attached below'}`,
          ``,
          `**Infringement Details:**`,
          reason,
          ``,
          `**Statement of Good Faith:**`,
          `I have a good faith belief that use of the material in the manner complained of is not authorized by the copyright owner, its agent, or the law.`
        );
      } else if (isIssue) {
        const issueCategory = suggestIssueTypeInput ? suggestIssueTypeInput.value : 'Other Quality Issue';
        const reason = document.getElementById('suggest-reason').value;

        bodyLines.push(
          `**Issue Category:** ${issueCategory}`,
          ``,
          `**Problem Details & Description:**`,
          reason || 'No additional details provided.'
        );
      } else {
        const newTitle = document.getElementById('suggest-title').value.trim();
        const newAuthor = document.getElementById('suggest-author').value.trim();
        const reason = document.getElementById('suggest-reason').value;

        const currentCats = drawerOriginalCategories;
        const proposedCats = [...drawerSelectedCategories];
        const addedCats = proposedCats.filter(c => !currentCats.includes(c));
        const removedCats = currentCats.filter(c => !proposedCats.includes(c));

        const origTags = drawerOriginalTags;
        const proposedTags = drawerActiveTags;
        const addedTags = proposedTags.filter(t => !origTags.includes(t));
        const removedTags = [...drawerRemovedTags];

        bodyLines.push(
          `**Proposed Title:** ${newTitle}`,
          `**Proposed Author:** ${newAuthor}`,
          `**Proposed Categories:** ${proposedCats.join(', ') || 'None'}`
        );

        if (addedCats.length > 0 || removedCats.length > 0) {
          let catDiffStr = [];
          if (addedCats.length > 0) catDiffStr.push(`+Added: ${addedCats.join(', ')}`);
          if (removedCats.length > 0) catDiffStr.push(`-Removed: ${removedCats.join(', ')}`);
          bodyLines.push(`**Category Changes:** ${catDiffStr.join(' | ')}`);
        }

        bodyLines.push(`**Proposed Tags:** ${proposedTags.join(', ') || 'None'}`);

        if (addedTags.length > 0 || removedTags.length > 0) {
          let tagDiffStr = [];
          if (addedTags.length > 0) tagDiffStr.push(`+Added: ${addedTags.join(', ')}`);
          if (removedTags.length > 0) tagDiffStr.push(`-Removed: ${removedTags.join(', ')}`);
          bodyLines.push(`**Tag Changes:** ${tagDiffStr.join(' | ')}`);
        }

        if (isReplacement && replacementImageUrl) {
          if (replaceFileName) {
            bodyLines.push(`**Replacement Filename:** ${replaceFileName}`);
          }
          bodyLines.push(`**Replacement Image:** ${replacementImageUrl}`);
          if (replacementImageUrl.startsWith('http')) {
            bodyLines.push(``, `### Replacement Preview`, `![Replacement Preview](${replacementImageUrl})`, ``);
          }
          if (replaceSelectedMeta) {
            bodyLines.push(`**Replacement Specs:** ${replaceSelectedMeta}`);
          }
        }

        bodyLines.push(``, `**Reason/Details:**`, reason);
      }

      bodyLines.push(``, `---`, `*Submitted via Storefront Screensaver Catalog Site*`);

      const issueBody = encodeURIComponent(bodyLines.join('\n'));
      const repoUrl = 'https://github.com/ultimatejimmy/storefront-screensavers';
      const githubIssueUrl = `${repoUrl}/issues/new?title=${issueTitle}&labels=${issueLabel}&body=${issueBody}`;

      window.open(githubIssueUrl, '_blank');
      closeSuggestDrawer();
    });
  }
});
