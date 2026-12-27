(function () {
  var API = 'https://bauhaus.cascadiacollections.workers.dev/api';
  var CACHE_LOAD_MS = 50;
  var SWIPE_THRESHOLD = 50;
  var now = new Date();
  var pad = function (n) {
    return n < 10 ? '0' + n : '' + n;
  };
  var today = now.getFullYear() + '-' + pad(now.getMonth() + 1) + '-' + pad(now.getDate());
  var dateParam = '?d=' + today;
  var bg = document.getElementById('bg');
  var attribution = document.getElementById('attribution');
  var loadToken = 0;

  // Tracks the date currently shown; starts as today, changes on swipe.
  var currentDate = today;

  var attrLink = document.createElement('a');
  attrLink.href = 'https://github.com/cascadiacollections/bauhaus';
  attrLink.rel = 'noopener noreferrer';
  attrLink.textContent = '🎨 bauhaus';
  attribution.appendChild(attrLink);

  function updateAttribution(title) {
    attrLink.textContent = '🎨 ' + title;
  }

  // Returns an ISO date string (YYYY-MM-DD) offset by `days` from `dateStr`.
  function offsetDate(dateStr, days) {
    var d = new Date(dateStr + 'T00:00:00Z');
    d.setUTCDate(d.getUTCDate() + days);
    return d.getUTCFullYear() + '-' + pad(d.getUTCMonth() + 1) + '-' + pad(d.getUTCDate());
  }

  // Loads the image and metadata for `date`, fading out then in.
  function loadDate(date) {
    var token = ++loadToken;
    var failed = false;
    bg.classList.remove('loaded');
    updateAttribution('bauhaus');
    bg.onerror = function () {
      if (token !== loadToken) return;
      if (bg.src.indexOf('data:image/svg') !== 0) {
        failed = true;
        bg.onerror = null;
        bg.src = FALLBACK;
        updateAttribution('bauhaus (offline fallback)');
      }
    };
    var imageLoadStart = Date.now();
    bg.onload = function () {
      if (token !== loadToken) return;
      if (Date.now() - imageLoadStart < CACHE_LOAD_MS) {
        bg.style.transition = 'none';
      } else {
        bg.style.transition = '';
      }
      bg.classList.add('loaded');
    };
    bg.src = date === today ? API + '/today' + dateParam : API + '/' + date;

    // Update attribution text immediately while fetch completes.
    if (date === today) {
      try {
        var cachedTitle = localStorage.getItem('bg-title');
        var cachedDate = localStorage.getItem('bg-date');
        if (cachedDate === today && cachedTitle) {
          updateAttribution(cachedTitle);
          return;
        }
      } catch (_e) {
        /* localStorage unavailable */
      }
    }

    var metaUrl = date === today ? API + '/today.json' + dateParam : API + '/' + date + '.json';
    fetch(metaUrl)
      .then(function (r) {
        if (!r.ok) throw new Error('Bauhaus metadata request failed: ' + r.status);
        return r.json();
      })
      .then(function (data) {
        if (token !== loadToken || failed) return;
        if (data && data.title) {
          if (date === today) {
            try {
              localStorage.setItem('bg-date', today);
              localStorage.setItem('bg-title', data.title);
            } catch (_e) {
              /* localStorage unavailable */
            }
          }
          updateAttribution(data.title);
        }
      })
      .catch(function () {
        /* attribution is non-critical */
      });
  }

  // Inline SVG fallback — used when the bauhaus Worker is unreachable so
  // visitors don't see a blank hero. Small (~1KB), Bauhaus-palette nod.
  var FALLBACK =
    'data:image/svg+xml;utf8,' +
    encodeURIComponent(
      '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1200 800" preserveAspectRatio="xMidYMid slice">' +
        '<defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1">' +
        '<stop offset="0" stop-color="#1a1a1a"/><stop offset="1" stop-color="#3a2a1a"/>' +
        '</linearGradient></defs>' +
        '<rect width="1200" height="800" fill="url(#g)"/>' +
        '<circle cx="380" cy="320" r="170" fill="#ff5f2e"/>' +
        '<rect x="600" y="120" width="320" height="320" fill="#f3c623"/>' +
        '<rect x="180" y="540" width="780" height="40" fill="#0b7a75"/>' +
        '</svg>'
    );

  bg.crossOrigin = 'anonymous';
  loadDate(today);

  if ('serviceWorker' in navigator) {
    window.addEventListener('load', function () {
      navigator.serviceWorker.register('/sw.js').catch(function () {
        /* best effort */
      });
    });
  }

  // ── Touch swipe navigation ──────────────────────────
  // Swipe right → previous day; swipe left → next day (capped at today).
  var touchId = null;
  var touchStartX = 0;
  var touchStartY = 0;

  document.addEventListener(
    'touchstart',
    function (e) {
      if (e.touches && e.touches.length > 1) {
        touchId = null;
        return;
      }
      var touch = e.changedTouches && e.changedTouches[0];
      if (!touch) return;
      touchId = touch.identifier;
      touchStartX = touch.clientX;
      touchStartY = touch.clientY;
    },
    { passive: true }
  );

  document.addEventListener(
    'touchcancel',
    function () {
      touchId = null;
    },
    { passive: true }
  );

  document.addEventListener(
    'touchend',
    function (e) {
      if (touchId === null) return;
      var touches = e.changedTouches || [];
      var touch = null;
      for (var i = 0; i < touches.length; i++) {
        if (touches[i].identifier === touchId) {
          touch = touches[i];
          break;
        }
      }
      if (!touch) return;
      touchId = null;

      var dx = touch.clientX - touchStartX;
      var dy = touch.clientY - touchStartY;
      // Require a mostly-horizontal swipe to avoid triggering on scrolls.
      if (Math.abs(dx) < SWIPE_THRESHOLD || Math.abs(dx) <= Math.abs(dy)) return;

      var nextDate;
      if (dx > 0) {
        // Swipe right → go back one day.
        nextDate = offsetDate(currentDate, -1);
      } else {
        // Swipe left → go forward one day, but not past today.
        var candidate = offsetDate(currentDate, 1);
        if (candidate > today) return;
        nextDate = candidate;
      }

      currentDate = nextDate;
      loadDate(currentDate);
    },
    { passive: true }
  );
})();
