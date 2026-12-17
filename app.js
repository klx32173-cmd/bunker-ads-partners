(() => {
  const BOT_USERNAME = 'CryptoBunkerGameBot';

  const tg = window.Telegram?.WebApp;

  // Единый формат юзернейма: строго один «@» (пустое значение остаётся пустым)
  function formatUsername(raw) {
    const name = String(raw ?? '').trim().replace(/^@+/, '');
    return name ? '@' + name : '';
  }
  // Убирает «@@» внутри произвольного текста (заголовки и описания старых записей)
  const singleAt = (text) => String(text ?? '').replace(/@{2,}/g, '@');

  // Верхний отступ шапки под системные кнопки Telegram («Закрыть», «⋯») в полноэкранном режиме.
  // Единственный источник правды — CSS-переменная --header-top-offset (её читает .top-header в style.css).
  const BUILD = '20261214-fs3';
  let lastSafeInfo = {};

  function isFullscreenNow() {
    // isFullscreen есть только в новых клиентах; ненулевые зоны безопасности бывают только в полном экране
    return tg?.isFullscreen === true;
  }

  function syncSafeArea() {
    let offset = 14;
    let safe = 0;
    let content = 0;
    try {
      safe = Number(tg?.safeAreaInset?.top || 0);
      content = Number(tg?.contentSafeAreaInset?.top || 0);
      const sum = safe + content;
      if (isFullscreenNow()) {
        // полный экран: поверх шапки лежат «✕ Crypto Bunker» и «⌄ ⋮» — отступ не меньше 88px
        offset = Math.max(88, Math.round(sum) + 8);
      } else if (sum > 0) {
        offset = Math.round(sum) + 8;
      } else {
        offset = 14;
      }
    } catch (e) {
      offset = 14;
    }
    lastSafeInfo = { safe, content, offset };
    document.documentElement.style.setProperty('--header-top-offset', `${offset}px`);
    // дублируем напрямую на элемент шапки — не зависит от версии/кэша style.css
    document.querySelectorAll('header.top-header, .top-header').forEach((el) => {
      el.style.setProperty('padding-top', `${offset}px`, 'important');
    });
    if (document.body) document.body.classList.toggle('tg-fullscreen', isFullscreenNow());
    renderSafeDebug();
  }

  // Диагностика: 5 быстрых касаний по шапке (или ?debug=1) показывают реальные значения Telegram
  function renderSafeDebug() {
    const el = document.getElementById('safeDebug');
    if (!el || el.style.display === 'none') return;
    el.textContent =
      `build ${BUILD}\n` +
      `tg ${tg?.version || '-'} · ${tg?.platform || '-'}\n` +
      `fullscreen: ${String(tg?.isFullscreen)}\n` +
      `safeTop: ${lastSafeInfo.safe} · contentTop: ${lastSafeInfo.content}\n` +
      `offset: ${lastSafeInfo.offset}px\n` +
      `innerH: ${window.innerHeight} · viewportH: ${tg?.viewportHeight || '-'}`;
  }
  function setupSafeDebug() {
    const box = document.createElement('pre');
    box.id = 'safeDebug';
    box.style.cssText =
      'position:fixed;left:8px;right:8px;bottom:84px;z-index:99999;margin:0;padding:10px;border-radius:12px;' +
      'background:rgba(0,0,0,.88);color:#7dffb3;font:12px/1.4 monospace;white-space:pre-wrap;display:none;';
    document.body.appendChild(box);
    const show = () => {
      box.style.display = box.style.display === 'none' ? 'block' : 'none';
      renderSafeDebug();
    };
    if (/[?&#]debug=1/.test(location.href) || /debug/.test(tg?.initDataUnsafe?.start_param || '')) show();
    let taps = 0;
    let timer = null;
    document.addEventListener(
      'click',
      (e) => {
        if (!e.target.closest?.('.top-header')) return;
        taps += 1;
        clearTimeout(timer);
        timer = setTimeout(() => (taps = 0), 1200);
        if (taps >= 5) {
          taps = 0;
          show();
        }
      },
      true
    );
  }
  document.addEventListener('DOMContentLoaded', setupSafeDebug);

  function enterFullscreen() {
    if (!tg) return;
    try {
      tg.ready();
      tg.expand();
    } catch (e) {}
    try {
      // requestFullscreen есть только в Bot API 8.0+ (старые клиенты бросают исключение — это нормально)
      if (typeof tg.requestFullscreen === 'function' && tg.isFullscreen !== true) tg.requestFullscreen();
    } catch (e) {}
    syncSafeArea();
  }

  if (tg) {
    try {
      tg.setHeaderColor?.('#06110e');
      tg.setBackgroundColor?.('#06110e');
      tg.setBottomBarColor?.('#06110e');
      tg.disableVerticalSwipes?.(); // свайп вниз не закрывает приложение
    } catch (e) {}

    ['fullscreenChanged', 'safeAreaChanged', 'contentSafeAreaChanged', 'viewportChanged'].forEach((ev) => {
      try {
        tg.onEvent(ev, syncSafeArea);
      } catch (e) {}
    });
    try {
      tg.onEvent('fullscreenFailed', (e) => {
        const code = String(e?.error || '');
        if (!code || code === 'ALREADY_FULLSCREEN') return;
        syncSafeArea();
      });
    } catch (e) {}

    enterFullscreen();
    syncSafeArea();
    document.addEventListener('DOMContentLoaded', syncSafeArea);
    // Некоторые клиенты игнорируют вызов до первой отрисовки или сообщают зоны с задержкой — перепроверяем
    [300, 800, 1600, 3000].forEach((ms) =>
      setTimeout(() => {
        if (tg.isFullscreen !== true) enterFullscreen();
        syncSafeArea();
      }, ms)
    );
    // Резерв: если Telegram заблокировал автозапуск, повторяем при первом касании
    const onFirstGesture = () => {
      enterFullscreen();
      ['pointerdown', 'touchstart', 'click'].forEach((ev) => document.removeEventListener(ev, onFirstGesture, true));
    };
    ['pointerdown', 'touchstart', 'click'].forEach((ev) =>
      document.addEventListener(ev, onFirstGesture, { capture: true, passive: true })
    );
  }

  const initData = tg?.initData || '';
  const tgUser = tg?.initDataUnsafe?.user || null;
  const currentUserId = Number(tgUser?.id || 0);

  const I18N = {
    ru: {
      adminBtn: 'АДМИН',
      campTitle: 'Запуск трафика в «Крипто-Бункер»',
      campSubtitle: '1 AC = 1 ₽ · 1 ⭐️ Stars = 2 AC · Серверная защита баланса',
      selectTariff: 'Выберите формат кампании',
      tariffSubName: 'Подписка на канал',
      tariffSubDesc: 'От 500 чел. · Автопроверка подписки в игре',
      tariffClickName: 'Переход на сайт / бота',
      tariffClickDesc: 'От 1 000 переходов · Трафик в заданиях',
      tariffVipName: 'VIP «Генеральный Партнёр»',
      tariffVipDesc: '1 слот · Шапка игры + закреп в канале',
      tariffPostName: 'Пост в канале Синдиката',
      tariffPostDesc: 'Публикация в новостном канале Синдиката',
      campaignParams: 'Параметры и аукцион',
      fieldTitle: 'Заголовок карточки в игре',
      fieldDesc: 'Короткое описание / призыв',
      fieldUrl: 'Ссылка (https://... или t.me/...)',
      fieldVolume: 'Объём выполнений',
      vipPackageLabel: 'Пакет VIP-закрепа «Генеральный Партнёр»',
      vipStartDate: 'Дата старта слота',
      fieldRegion: 'Регион игроков',
      fieldPremium: 'Аудитория',
      premiumOnlyTitle: 'Только Telegram Premium',
      auctionTitle: 'Аукцион за 1-е место в списке заданий',
      fieldErid: 'Рекламный токен erid (опционально, для РФ)',
      livePreview: 'Живой предпросмотр в «Крипто-Бункер»',
      totalToPay: 'К списанию с баланса AC',
      launchCampaignBtn: 'Запустить кампанию',
      leagueTitle: 'Лига Синдикатов и Партнёрка',
      leagueSubtitle: 'Подключите канал и получайте 10% → 15% → 20% в AC с оборота',
      connectChannelTitle: 'Подключение канала в Лигу Синдикатов',
      guideStep1: 'Добавьте бота <strong>@CryptoBunkerGameBot</strong> в администраторы канала с правом просмотра участников.',
      guideStep2: 'Введите <strong>@username</strong> канала и нажмите «Проверить и подключить в Лигу». Сервер проверит права бота и ваши права владельца/админа.',
      verifyChannelBtn: 'Проверить и подключить в Лигу',
      partnerCabinetTitle: 'Кабинет канала Синдиката',
      noChannelYet: 'Канал ещё не подключён. Пройдите проверку выше, чтобы попасть в рейтинг Лиги и получить партнёрскую ссылку.',
      top3ActiveBadge: 'ТОП-3 ЛИГИ: Бесплатный трафик из Заданий игры активен!',
      leagueRankLabel: 'Место в Лиге',
      membersLabel: 'Участников',
      teamIncomeLabel: 'Доход команды / ч',
      partnerLinkLabel: 'Партнёрская ссылка для постов',
      copyBtn: 'Копировать',
      partnerRateLabel: 'Текущая партнёрская ставка',
      partnerTurnoverLabel: 'Суммарный оборот',
      claimableBonusLabel: 'Доступно к переводу на баланс AC',
      claimBonusBtn: 'Перевести на рекламный баланс AC',
      ordersTitle: 'Мои кампании и статистика',
      ordersSubtitle: 'Живой счётчик из «Крипто-Бункера» и возврат остатка AC',
      refreshBtn: 'Обновить',
      balanceTitle: 'Пополнение баланса AC',
      balanceSubtitle: 'Бонусы за объём: +5% от 5 000, +10% от 15 000, +15% от 50 000 AC',
      choosePackageTitle: 'Выберите пакет или введите сумму AC',
      customAmountLabel: 'Произвольная сумма (AC, от 100)',
      youWillReceive: 'Итого к зачислению с бонусом',
      paymentMethodTitle: 'Способ оплаты',
      starsDesc: 'Мгновенное выставление официального счёта в Telegram Stars (1 ⭐️ = 2 AC). Начисление происходит автоматически после подтверждения платежа сервером.',
      payStarsBtn: 'Оплатить через Telegram Stars',
      sbpProofLabel: 'Комментарий / детали перевода / чек',
      submitDepositBtn: 'Отправить заявку на проверку',
      cryptoWalletLabel: 'Кошелёк TON / USDT (TON Network)',
      txHashLabel: 'Хэш транзакции (tx_hash)',
      submitCryptoBtn: 'Отправить заявку с хэшем транзакции',
      depositsHistoryTitle: 'История заявок на пополнение',
      navCampaigns: 'Кампании',
      navLeague: 'Лига',
      navOrders: 'Заказы',
      navBalance: 'Баланс',
      scheduleLabel: 'Дата и время запуска',
      scheduleLabelRequired: 'Дата и время бронирования (обязательно)',
      startNowTitle: 'Сразу после оплаты',
      startNowSub: 'Задание появится в игре мгновенно',
      gatewayNotice: 'Шлюз СБП / Карты проходит финальную модерацию, сейчас доступна оплата через Telegram Stars и TON.',
    },
    en: {
      adminBtn: 'ADMIN',
      campTitle: 'Launch Traffic in Crypto Bunker',
      campSubtitle: '1 AC = 1 ₽ · 1 ⭐️ Stars = 2 AC · Server-enforced balance',
      selectTariff: 'Select campaign format',
      tariffSubName: 'Channel Subscription',
      tariffSubDesc: 'From 500 subs · Auto-verified in game',
      tariffClickName: 'Site / Bot Visit',
      tariffClickDesc: 'From 1,000 clicks · Task feed traffic',
      tariffVipName: 'VIP «General Partner»',
      tariffVipDesc: '1 slot · Game header + channel pin',
      tariffPostName: 'Syndicate News Post',
      tariffPostDesc: 'Published in Syndicate news channel',
      campaignParams: 'Parameters & Auction',
      fieldTitle: 'Card title inside game',
      fieldDesc: 'Short description / CTA',
      fieldUrl: 'Target URL (https://... or t.me/...)',
      fieldVolume: 'Target completions',
      vipPackageLabel: 'VIP «General Partner» package',
      vipStartDate: 'VIP slot start date',
      fieldRegion: 'Player region',
      fieldPremium: 'Audience',
      premiumOnlyTitle: 'Telegram Premium only',
      auctionTitle: '1st-place task auction boost',
      fieldErid: 'Ad token erid (optional, RU law)',
      livePreview: 'Live Preview inside Crypto Bunker',
      totalToPay: 'Total to deduct from AC balance',
      launchCampaignBtn: 'Launch Campaign',
      leagueTitle: 'Syndicate League & Partner Tier',
      leagueSubtitle: 'Connect channel and earn 10% → 15% → 20% in AC on turnover',
      connectChannelTitle: 'Connect Channel to Syndicate League',
      guideStep1: 'Add <strong>@CryptoBunkerGameBot</strong> as channel admin with member-view permission.',
      guideStep2: 'Enter channel <strong>@username</strong> and tap «Verify & Join League». Server checks both bot and your admin/owner rights.',
      verifyChannelBtn: 'Verify & Join League',
      partnerCabinetTitle: 'Syndicate Channel Cabinet',
      noChannelYet: 'No channel connected yet. Verify your channel above to enter the League ranking and get your partner link.',
      top3ActiveBadge: 'TOP-3 LEAGUE: Free game task traffic is active!',
      leagueRankLabel: 'League Rank',
      membersLabel: 'Members',
      teamIncomeLabel: 'Squad Income / hr',
      partnerLinkLabel: 'Partner post link',
      copyBtn: 'Copy',
      partnerRateLabel: 'Current partner rate',
      partnerTurnoverLabel: 'Cumulative turnover',
      claimableBonusLabel: 'Available to claim into AC balance',
      claimBonusBtn: 'Claim to Ads Balance AC',
      ordersTitle: 'My Campaigns & Live Stats',
      ordersSubtitle: 'Live completions from Crypto Bunker & unused AC refund',
      refreshBtn: 'Refresh',
      balanceTitle: 'Top Up AC Balance',
      balanceSubtitle: 'Volume bonuses: +5% from 5,000, +10% from 15,000, +15% from 50,000 AC',
      choosePackageTitle: 'Choose package or enter AC amount',
      customAmountLabel: 'Custom amount (AC, min 100)',
      youWillReceive: 'Total credited with bonus',
      paymentMethodTitle: 'Payment method',
      starsDesc: 'Instant official Telegram Stars invoice (1 ⭐️ = 2 AC). Credited automatically after server payment confirmation.',
      payStarsBtn: 'Pay with Telegram Stars',
      sbpProofLabel: 'Transfer note / receipt details',
      submitDepositBtn: 'Submit deposit for review',
      cryptoWalletLabel: 'TON / USDT Wallet (TON Network)',
      txHashLabel: 'Transaction hash (tx_hash)',
      submitCryptoBtn: 'Submit deposit with tx_hash',
      depositsHistoryTitle: 'Deposit requests history',
      navCampaigns: 'Campaigns',
      navLeague: 'League',
      navOrders: 'Orders',
      navBalance: 'Balance',
      scheduleLabel: 'Launch date and time',
      scheduleLabelRequired: 'Booking date and time (required)',
      startNowTitle: 'Right after payment',
      startNowSub: 'The task goes live in the game instantly',
      gatewayNotice: 'The SBP / Card gateway is in final moderation. Telegram Stars and TON payments are available right now.',
    },
  };

  function detectInitialLang() {
    const code = String(tgUser?.language_code || navigator.language || 'ru').split(/[-_]/)[0].toLowerCase();
    return ['ru', 'uk', 'be', 'kk'].includes(code) ? 'ru' : 'en';
  }

  const DAY_MS = 86400000;
  // true — оплата картой/СБП в режиме ожидания. После активации магазина Robokassa поставить false.
  const ROBOKASSA_SOON = true;
  const $ = (id) => document.getElementById(id);

  const state = {
    lang: detectInitialLang(),
    activeTab: 'campaigns',
    tariff: 'tg_channel_sub',
    vipDays: 1,
    depositAc: 500,
    depositMethod: 'stars',
    isAdmin: false, // выставляется ТОЛЬКО ответом сервера (/api/ads-state), а не данными клиента
    advertiser: {
      ads_balance: 0,
      partner_turnover_ac: 0,
      partner_claimed_ac: 0,
    },
    channel: null,
    channelRank: null,
    allChannels: [],
    myChannels: [],
    summary: {},
    network: null,
    showcase: null,
    gateways: { yookassa: false, robokassa: true },
    tonPayment: null,
    orders: [],
    deposits: [],
    bookedVipRanges: [], // [{ start: ms, end: ms }]
    adminData: {
      analytics: null,
      deposits: [],
      orders: [],
      channels: [],
      vip_banners: [],
    },
  };

  const ERROR_TEXTS = {
    ru: {
      MISSING_INIT_DATA: 'Откройте кабинет внутри Telegram',
      INIT_DATA_EXPIRED: 'Сессия устарела — перезапустите мини-приложение',
      INVALID_INIT_DATA_SIGNATURE: 'Не удалось подтвердить аккаунт Telegram',
      INSUFFICIENT_ADS_BALANCE: 'Недостаточно AC на рекламном балансе',
      VIP_DATES_ALREADY_BOOKED: 'Это время VIP-слота уже занято',
      SCHEDULED_AT_REQUIRED: 'Укажите дату и время старта',
      SCHEDULED_IN_PAST: 'Время старта уже прошло',
      SCHEDULED_TOO_FAR: 'Бронирование возможно не дальше чем на 120 дней',
      INVALID_SCHEDULED_AT: 'Некорректная дата старта',
      INVALID_TARGET_URL: 'Укажите корректную ссылку (https://... или t.me/...)',
      TARGET_URL_REQUIRED: 'Укажите ссылку для кампании',
      TITLE_REQUIRED: 'Введите заголовок (минимум 2 символа)',
      INVALID_CHANNEL_USERNAME: 'Некорректный @username канала',
      CHANNEL_NOT_FOUND_OR_INACCESSIBLE: 'Канал не найден или недоступен',
      TARGET_IS_NOT_A_CHANNEL: 'Это не канал',
      BOT_NOT_CHANNEL_ADMIN: 'Добавьте @CryptoBunkerGameBot в администраторы канала',
      USER_NOT_CHANNEL_OWNER_OR_ADMIN: 'Подключить можно только канал, где вы создатель или администратор',
      CHANNEL_OWNED_BY_ANOTHER_USER: 'Канал уже подключён другим пользователем',
      NOTHING_TO_CLAIM: 'Пока нечего переводить',
      ORDER_ALREADY_FINISHED: 'Кампания уже завершена или остановлена',
      ORDER_NOT_FOUND: 'Кампания не найдена',
      FORBIDDEN_ADMIN_ONLY: 'Доступ запрещён',
      INVALID_USER_ID: 'Некорректный Telegram ID',
      INVALID_AMOUNT: 'Некорректная сумма',
      INVALID_VIP_PACKAGE: 'Некорректный VIP-пакет',
      INVALID_BASE_AC_AMOUNT: 'Сумма пополнения: от 100 AC',
      BALANCE_CONFLICT_RETRY: 'Баланс обновляется, повторите действие',
      CLAIM_CONFLICT_RETRY: 'Баланс обновляется, повторите действие',
      TELEGRAM_INVOICE_FAILED: 'Не удалось создать счёт Telegram Stars',
      CHANNEL_NOT_VERIFIED: 'Сначала подключите и подтвердите канал (бот должен быть администратором)',
      USER_NOT_FOUND: 'Пользователь с таким Telegram ID не найден',
      USERNAME_NOT_FOUND: 'Пользователь с таким @username не найден — укажите Telegram ID',
      INVALID_REWARD: 'Укажите награду игроку (от 1 ◈)',
      INVALID_CAMPAIGN_TYPE: 'Выберите тип задания',
      TON_PAYMENT_NOT_FOUND: 'Перевод пока не найден — подождите 1–2 минуты и проверьте снова',
      TON_RATE_UNAVAILABLE: 'Не удалось получить курс TON, попробуйте позже',
      TONCENTER_UNAVAILABLE: 'Toncenter временно недоступен, попробуйте позже',
      PAYMENT_ALREADY_USED: 'Этот платёж уже был зачтён',
      YOOKASSA_NOT_CONFIGURED: 'Шлюз СБП / Карты проходит финальную модерацию, сейчас доступна оплата через Telegram Stars и TON',
      YOOKASSA_CREATE_FAILED: 'Не удалось создать платёж',
      ROBOKASSA_CREATE_FAILED: 'Не удалось создать платёж Robokassa, попробуйте позже',
    },
    en: {
      MISSING_INIT_DATA: 'Open the cabinet inside Telegram',
      INIT_DATA_EXPIRED: 'Session expired — restart the mini app',
      INVALID_INIT_DATA_SIGNATURE: 'Telegram account could not be verified',
      INSUFFICIENT_ADS_BALANCE: 'Not enough AC on your ads balance',
      VIP_DATES_ALREADY_BOOKED: 'This VIP slot time is already booked',
      SCHEDULED_AT_REQUIRED: 'Choose a start date and time',
      SCHEDULED_IN_PAST: 'Start time is in the past',
      SCHEDULED_TOO_FAR: 'You can book up to 120 days ahead',
      INVALID_SCHEDULED_AT: 'Invalid start date',
      INVALID_TARGET_URL: 'Enter a valid link (https://... or t.me/...)',
      TARGET_URL_REQUIRED: 'Target link is required',
      TITLE_REQUIRED: 'Enter a title (min 2 characters)',
      INVALID_CHANNEL_USERNAME: 'Invalid channel @username',
      CHANNEL_NOT_FOUND_OR_INACCESSIBLE: 'Channel not found or inaccessible',
      TARGET_IS_NOT_A_CHANNEL: 'This is not a channel',
      BOT_NOT_CHANNEL_ADMIN: 'Add @CryptoBunkerGameBot as a channel admin',
      USER_NOT_CHANNEL_OWNER_OR_ADMIN: 'Only a channel creator or admin can connect it',
      CHANNEL_OWNED_BY_ANOTHER_USER: 'Channel is already connected by another user',
      NOTHING_TO_CLAIM: 'Nothing to claim yet',
      ORDER_ALREADY_FINISHED: 'Campaign is already finished or stopped',
      ORDER_NOT_FOUND: 'Campaign not found',
      FORBIDDEN_ADMIN_ONLY: 'Access denied',
      INVALID_USER_ID: 'Invalid Telegram ID',
      INVALID_AMOUNT: 'Invalid amount',
      INVALID_VIP_PACKAGE: 'Invalid VIP package',
      INVALID_BASE_AC_AMOUNT: 'Top-up amount: from 100 AC',
      BALANCE_CONFLICT_RETRY: 'Balance is updating, try again',
      CLAIM_CONFLICT_RETRY: 'Balance is updating, try again',
      TELEGRAM_INVOICE_FAILED: 'Could not create a Telegram Stars invoice',
      CHANNEL_NOT_VERIFIED: 'Connect and verify the channel first (the bot must be an admin)',
      USER_NOT_FOUND: 'No user with this Telegram ID',
      USERNAME_NOT_FOUND: 'No user with this @username — use the Telegram ID',
      INVALID_REWARD: 'Enter the player reward (from 1 ◈)',
      INVALID_CAMPAIGN_TYPE: 'Choose a task type',
      TON_PAYMENT_NOT_FOUND: 'Transfer not found yet — wait 1–2 minutes and check again',
      TON_RATE_UNAVAILABLE: 'Could not get the TON rate, try later',
      TONCENTER_UNAVAILABLE: 'Toncenter is temporarily unavailable, try later',
      PAYMENT_ALREADY_USED: 'This payment has already been credited',
      YOOKASSA_NOT_CONFIGURED: 'The SBP / Card gateway is in final moderation. Telegram Stars and TON payments are available now',
      YOOKASSA_CREATE_FAILED: 'Could not create a payment',
      ROBOKASSA_CREATE_FAILED: 'Could not create a Robokassa payment, try later',
    },
  };

  const STATUS_TEXTS = {
    ru: {
      active: 'Активна',
      scheduled: 'Запланирована',
      queued: 'В очереди',
      completed: 'Завершена',
      stopped: 'Остановлена',
      paused: 'На паузе',
      pending_moderation: 'На модерации',
      rejected: 'Отклонена',
      pending: 'Ожидает',
      paid: 'Оплачено',
    },
    en: {
      active: 'Active',
      scheduled: 'Scheduled',
      queued: 'Queued',
      completed: 'Completed',
      stopped: 'Stopped',
      paused: 'Paused',
      pending_moderation: 'In moderation',
      rejected: 'Rejected',
      pending: 'Pending',
      paid: 'Paid',
    },
  };

  const TYPE_TEXTS = {
    ru: { tg_channel_sub: '📢 Подписка', link_visit: '🔗 Переход', vip_banner: '👑 VIP-закреп', syndicate_post: '📡 Пост' },
    en: { tg_channel_sub: '📢 Subscription', link_visit: '🔗 Visit', vip_banner: '👑 VIP pin', syndicate_post: '📡 Post' },
  };

  function t(key) {
    return I18N[state.lang]?.[key] || I18N.ru[key] || key;
  }

  function errText(code) {
    const c = String(code || '');
    return ERROR_TEXTS[state.lang]?.[c] || ERROR_TEXTS.ru[c] || c;
  }

  function statusText(s) {
    return STATUS_TEXTS[state.lang]?.[s] || STATUS_TEXTS.ru[s] || s;
  }

  function fmtNum(val) {
    const n = Number(val || 0);
    return Number.isInteger(n) ? n.toLocaleString('ru-RU') : n.toLocaleString('ru-RU', { maximumFractionDigits: 2 });
  }

  function fmtDateTime(value) {
    const ms = typeof value === 'number' ? value : Date.parse(value || '');
    if (!Number.isFinite(ms)) return '—';
    return new Date(ms).toLocaleString(state.lang === 'ru' ? 'ru-RU' : 'en-GB', {
      day: '2-digit',
      month: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
    });
  }

  function escapeHtml(str) {
    return String(str ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function showToast(msg, type = 'info') {
    const wrap = $('toastContainer');
    if (!wrap) return;
    const el = document.createElement('div');
    el.className = `toast ${type === 'error' ? 'error' : type === 'gold' ? 'gold' : ''}`;
    el.textContent = msg;
    wrap.appendChild(el);
    setTimeout(() => el.remove(), 3400);
  }

  function askConfirm(text) {
    return new Promise((resolve) => {
      if (tg?.showConfirm) {
        tg.showConfirm(text, (ok) => resolve(Boolean(ok)));
      } else {
        resolve(window.confirm(text));
      }
    });
  }

  function applyTranslations() {
    document.documentElement.lang = state.lang;
    $('langLabel').textContent = state.lang.toUpperCase();
    document.querySelectorAll('[data-i18n]').forEach((el) => {
      const k = el.getAttribute('data-i18n');
      if (I18N[state.lang]?.[k]) {
        el.innerHTML = I18N[state.lang][k];
      }
    });
    updateTariffUI();
    updateCampaignCalcAndPreview();
    updateDepositCalc();
    renderPartnerUI();
    renderOrdersList();
    renderDepositsList();
  }

  function initHeaderUser() {
    const nameEl = $('userName');
    const subEl = $('userSub');
    const avatarEl = $('userAvatar');

    if (tgUser) {
      const displayName = [tgUser.first_name, tgUser.last_name].filter(Boolean).join(' ') || tgUser.username || `User #${tgUser.id}`;
      nameEl.textContent = displayName;
      subEl.textContent = tgUser.username ? `${formatUsername(tgUser.username)} · ID ${tgUser.id}` : `ID ${tgUser.id}`;
      if (tgUser.photo_url) {
        avatarEl.innerHTML = `<img src="${escapeHtml(tgUser.photo_url)}" alt="" />`;
      } else {
        avatarEl.textContent = displayName.slice(0, 1).toUpperCase();
      }
    } else {
      nameEl.textContent = 'Guest Preview';
      subEl.textContent = 'Telegram WebApp';
    }

    // «👑 АДМИН» скрыта по умолчанию и показывается только после подтверждения сервером
    $('adminHeaderBtn').classList.add('hidden');
  }

  function applyAdminVisibility() {
    $('adminHeaderBtn').classList.toggle('hidden', !state.isAdmin);
    if (!state.isAdmin && state.activeTab === 'admin') switchTab('campaigns');
  }

  let ordersTimer = null;
  function syncOrdersPolling() {
    if (ordersTimer) clearInterval(ordersTimer);
    ordersTimer = null;
    if (state.activeTab === 'orders') {
      ordersTimer = setInterval(() => {
        if (!document.hidden) loadAdsState(true);
      }, 15000);
    }
  }

  function switchTab(tabName) {
    if (tabName === 'admin' && !state.isAdmin) {
      showToast(errText('FORBIDDEN_ADMIN_ONLY'), 'error');
      return;
    }
    state.activeTab = tabName;

    document.querySelectorAll('.tab-panel').forEach((p) => {
      p.classList.toggle('active', p.id === `tab-${tabName}`);
    });

    document.querySelectorAll('.nav-item').forEach((btn) => {
      btn.classList.toggle('active', btn.getAttribute('data-tab') === tabName);
    });

    if (tabName === 'orders') loadOrders();
    if (tabName === 'balance') loadAdsState(true);
    if (tabName === 'league') loadLeagueState();
    if (tabName === 'admin') loadAdminDashboard();
    syncOrdersPolling();
  }

  // ───────── Дата и время старта ─────────
  function pad2(n) {
    return String(n).padStart(2, '0');
  }

  function toLocalInputValue(d) {
    return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}T${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
  }

  function isScheduleRequired() {
    return state.tariff === 'vip_banner' || state.tariff === 'syndicate_post';
  }

  function getScheduledStart() {
    const nowChecked = Boolean($('campStartNowCheck')?.checked);
    if (!isScheduleRequired() && nowChecked) return { immediate: true, ms: Date.now(), iso: null };
    const v = $('campScheduleInput')?.value || '';
    const ms = v ? new Date(v).getTime() : NaN;
    return {
      immediate: false,
      ms: Number.isFinite(ms) ? ms : null,
      iso: Number.isFinite(ms) ? new Date(ms).toISOString() : null,
    };
  }

  function updateScheduleUI() {
    const required = isScheduleRequired();
    const toggle = $('startNowToggle');
    const input = $('campScheduleInput');
    const label = $('scheduleLabel');
    const hint = $('scheduleHint');
    const nowCheck = $('campStartNowCheck');
    if (!input || !toggle) return;

    const nextSlot = new Date(Math.ceil((Date.now() + 30 * 60 * 1000) / 600000) * 600000);
    input.min = toLocalInputValue(new Date());

    if (required) {
      toggle.classList.add('hidden');
      input.classList.remove('hidden');
      input.required = true;
      if (!input.value) input.value = toLocalInputValue(nextSlot);
      label.textContent = t('scheduleLabelRequired');
      hint.textContent = state.lang === 'ru' ? 'Обязательно' : 'Required';
    } else {
      toggle.classList.remove('hidden');
      const later = !nowCheck.checked;
      input.classList.toggle('hidden', !later);
      input.required = later;
      if (later && !input.value) input.value = toLocalInputValue(nextSlot);
      label.textContent = t('scheduleLabel');
      hint.textContent = later ? (state.lang === 'ru' ? 'По расписанию' : 'Scheduled') : t('startNowTitle');
    }
  }

  // Расчёт стоимости кампании (синхронизирован с сервером /api/create-campaign.js)
  function getCampaignDraftCalculation() {
    const audience = $('campAudienceSelect')?.value || 'all';
    const premiumOnly = audience === 'premium';
    const premiumMult = audience === 'all' ? 1.0 : 1.5; // любой таргетинг аудитории = +50%
    const boostPct = Number($('bidBoostRange')?.value || 0);
    const bidMultiplier = Number((1 + boostPct / 100).toFixed(2));
    const region = $('campRegionSelect')?.value || 'WORLD';

    let targetCount = 1;
    let unitPrice = 0;
    let totalCost = 0;
    let vipStartMs = null;
    let vipEndMs = null;

    if (state.tariff === 'tg_channel_sub') {
      const rawVol = Number($('campVolumeInput')?.value || 500);
      targetCount = Math.max(500, Math.floor(rawVol));
      unitPrice = Number((3 * premiumMult * bidMultiplier).toFixed(4));
      totalCost = Number((targetCount * unitPrice).toFixed(2));
    } else if (state.tariff === 'link_visit') {
      const rawVol = Number($('campVolumeInput')?.value || 1000);
      targetCount = Math.max(1000, Math.floor(rawVol));
      unitPrice = Number((1.5 * premiumMult * bidMultiplier).toFixed(4));
      totalCost = Number((targetCount * unitPrice).toFixed(2));
    } else if (state.tariff === 'vip_banner') {
      const vipBase = { 1: 10000, 3: 27000, 7: 55000 }[state.vipDays] || 10000;
      targetCount = 1;
      unitPrice = Number((vipBase * premiumMult * bidMultiplier).toFixed(2));
      totalCost = unitPrice;
      vipStartMs = getScheduledStart().ms;
      if (vipStartMs) vipEndMs = vipStartMs + state.vipDays * DAY_MS;
    } else if (state.tariff === 'syndicate_post') {
      targetCount = 1;
      unitPrice = Number((5000 * premiumMult * bidMultiplier).toFixed(2));
      totalCost = unitPrice;
    }

    return {
      tariff: state.tariff,
      region,
      audience,
      premiumOnly,
      boostPct,
      bidMultiplier,
      targetCount,
      unitPrice,
      totalCost,
      vipDays: state.vipDays,
      vipStartMs,
      vipEndMs,
    };
  }

  function checkVipDateConflict(startMs, endMs) {
    if (!startMs || !endMs) return false;
    return state.bookedVipRanges.some((r) => r.start < endMs && r.end > startMs);
  }

  function updateTariffUI() {
    document.querySelectorAll('.tariff-card').forEach((card) => {
      card.classList.toggle('active', card.getAttribute('data-tariff') === state.tariff);
    });

    const tgGroup = $('tgChannelGroup');
    const urlGroup = $('targetUrlGroup');
    const volGroup = $('volumeFieldGroup');
    const vipGroup = $('vipFieldGroup');
    const volInput = $('campVolumeInput');
    const minHint = $('minVolumeHint');

    tgGroup.classList.remove('hidden');
    urlGroup.classList.remove('hidden');
    volGroup.classList.add('hidden');
    vipGroup.classList.add('hidden');

    if (state.tariff === 'tg_channel_sub') {
      volGroup.classList.remove('hidden');
      volInput.min = '500';
      if (Number(volInput.value) < 500) volInput.value = '500';
      minHint.textContent = state.lang === 'ru' ? 'Мин: 500 чел.' : 'Min: 500 subs';
    } else if (state.tariff === 'link_visit') {
      volGroup.classList.remove('hidden');
      volInput.min = '1000';
      if (Number(volInput.value) < 1000) volInput.value = '1000';
      minHint.textContent = state.lang === 'ru' ? 'Мин: 1 000 переходов' : 'Min: 1,000 clicks';
    } else if (state.tariff === 'vip_banner') {
      vipGroup.classList.remove('hidden');
    }
    updateChannelFieldsUI();
    updateScheduleUI();
  }

  function updateCampaignCalcAndPreview() {
    const calc = getCampaignDraftCalculation();
    $('bidBoostBadge').textContent = `+${calc.boostPct}% (x${calc.bidMultiplier.toFixed(2)})`;
    $('previewSortTag').textContent = `bid_multiplier: ${calc.bidMultiplier.toFixed(2)}`;
    $('totalCostDisplay').textContent = `${fmtNum(calc.totalCost)} AC`;
    $('unitPriceDisplay').textContent = `${fmtNum(calc.unitPrice)} AC / ${
      state.tariff === 'tg_channel_sub' ? 'sub' : state.tariff === 'link_visit' ? 'click' : 'slot'
    }`;
    $('availableBalHint').textContent =
      `${state.lang === 'ru' ? 'Доступно' : 'Available'}: ${fmtNum(state.advertiser.ads_balance)} AC`;

    // Проверка занятости VIP-слота по времени
    if (state.tariff === 'vip_banner') {
      const conflict = checkVipDateConflict(calc.vipStartMs, calc.vipEndMs);
      const dot = document.querySelector('#vipAvailabilityBox .status-dot');
      const txt = $('vipAvailabilityText');
      if (!calc.vipStartMs) {
        dot.classList.add('busy');
        txt.textContent = state.lang === 'ru' ? 'Выберите дату и время старта слота' : 'Choose slot start date and time';
      } else if (conflict) {
        dot.classList.add('busy');
        txt.textContent =
          state.lang === 'ru'
            ? `Слот ${fmtDateTime(calc.vipStartMs)} — ${fmtDateTime(calc.vipEndMs)} уже занят! Выберите другое время.`
            : `Slot ${fmtDateTime(calc.vipStartMs)} — ${fmtDateTime(calc.vipEndMs)} is already booked! Choose another time.`;
      } else {
        dot.classList.remove('busy');
        txt.textContent =
          state.lang === 'ru'
            ? `Слот свободен: ${fmtDateTime(calc.vipStartMs)} — ${fmtDateTime(calc.vipEndMs)} (${calc.vipDays} дн.)`
            : `Slot is free: ${fmtDateTime(calc.vipStartMs)} — ${fmtDateTime(calc.vipEndMs)} (${calc.vipDays} d.)`;
      }
    }

    // Живой предпросмотр карточки в стиле «Крипто-Бункера»
    const title = $('campTitleInput')?.value.trim() || (state.lang === 'ru' ? 'Название задания в Бункере' : 'Bunker Task Title');
    const desc = $('campDescInput')?.value.trim() || (state.lang === 'ru' ? 'Описание предложения для игроков' : 'Offer description for players');
    const erid = $('campEridInput')?.value.trim();
    const isVip = state.tariff === 'vip_banner';
    const baseReward = { tg_channel_sub: 3000, link_visit: 2000, vip_banner: 10000, syndicate_post: 4000 }[state.tariff] || 2000;
    const rewardCredits = Math.round(baseReward * calc.bidMultiplier);

    const previewHtml = `
      <div class="bunker-preview-card ${isVip ? 'vip-preview' : ''}">
        <div class="bunker-preview-top">
          <span class="bunker-preview-badge">${isVip ? '👑 GENERAL PARTNER VIP' : '⚡ BUNKER TASK'}</span>
          <span class="bunker-preview-reward">+${fmtNum(rewardCredits)} ◈</span>
        </div>
        <div class="bunker-preview-title">${escapeHtml(title)}</div>
        <div class="bunker-preview-desc">${escapeHtml(desc)}</div>
        <div class="bunker-preview-meta">
          <span class="meta-pill">🌍 ${escapeHtml(calc.region)}</span>
          ${audienceLabel(calc.audience) ? `<span class="meta-pill">${audienceLabel(calc.audience)}</span>` : ''}
          ${calc.boostPct > 0 ? `<span class="meta-pill">🔥 TOP +${calc.boostPct}%</span>` : ''}
          ${erid ? `<span class="meta-pill">erid: ${escapeHtml(erid)}</span>` : ''}
        </div>
      </div>
    `;
    $('livePreviewContainer').innerHTML = previewHtml;
    renderShowcase();
  }

  function audienceLabel(aud, premiumOnly) {
    const a = aud || (premiumOnly ? 'premium' : 'all');
    return { all: '', active: '🔥 Живые игроки', leveled: '⚙️ Прокачанные', premium: '💎 Premium' }[a] || '';
  }

  // Индикатор витрины игры: «Активно в игре: X / 10» и прогноз для текущей ставки
  function renderShowcase() {
    const box = $('showcaseBox');
    const track = $('showcaseTrack');
    if (!box || !track) return;
    const isTask = state.tariff === 'tg_channel_sub' || state.tariff === 'link_visit';
    box.classList.toggle('hidden', !isTask);
    track.classList.toggle('hidden', !isTask);
    if (!isTask) return;

    const sc = state.showcase;
    const dot = box.querySelector('.status-dot');
    const text = $('showcaseText');
    if (!sc) {
      text.textContent = 'Витрина игры: загрузка…';
      return;
    }
    const bid = getCampaignDraftCalculation().bidMultiplier;
    const full = sc.active >= sc.limit;
    const willQueue = full && sc.min_bid != null && bid <= sc.min_bid;
    $('showcaseFill').style.width = `${Math.min(100, Math.round((sc.active / sc.limit) * 100))}%`;

    let msg = `Активно в игре: ${sc.active} / ${sc.limit}`;
    if (sc.queued > 0) msg += ` · в очереди: ${sc.queued}`;
    if (!full) msg += ' · есть свободные места, старт сразу';
    else if (willQueue) msg += ` · ставка x${bid.toFixed(2)} не выше минимальной x${Number(sc.min_bid).toFixed(2)}: заказ встанет в очередь`;
    else msg += ' · ставка выше минимальной: старт сразу, самый слабый контракт уйдёт в очередь';
    text.textContent = msg;
    dot.classList.toggle('busy', willQueue);
  }

  function renderNetworkStats() {
    const n = state.network;
    if (!n) return;
    $('netPlayersValue').textContent = fmtNum(n.active_players);
    $('netContractsValue').textContent = fmtNum(n.contracts_completed);
    $('netChannelsValue').textContent = fmtNum(n.channels_in_league);
  }

  function renderOrdersSummary() {
    const s = state.summary || {};
    $('sumSubs').textContent = fmtNum(s.subs_total || 0);
    $('sumClicks').textContent = fmtNum(s.clicks_total || 0);
    $('sumSpent').textContent = `${fmtNum(s.spent_ac || 0)} AC`;
    $('sumCampaigns').textContent = fmtNum(s.total_campaigns || 0);
    $('sumActive').textContent = fmtNum(s.active_now || 0);
    $('sumQueued').textContent = fmtNum((s.queued_now || 0) + (s.scheduled_now || 0));
  }

  function renderChannelSelect() {
    const sel = $('campChannelSelect');
    if (!sel) return;
    const prev = sel.value;
    const chans = state.myChannels || [];
    if (!chans.length) {
      sel.innerHTML = '<option value="">— нет подтверждённых каналов: подключите ниже —</option>';
      sel.disabled = true;
      return;
    }
    sel.disabled = false;
    sel.innerHTML = chans
      .map(
        (c) =>
          `<option value="${escapeHtml(c.channel_username)}">${escapeHtml(formatUsername(c.channel_username))} · ${fmtNum(c.members_count || 0)} уч.</option>`
      )
      .join('');
    if (prev && chans.some((c) => c.channel_username === prev)) sel.value = prev;
  }

  function updateChannelFieldsUI() {
    const isSub = state.tariff === 'tg_channel_sub';
    $('campChannelSelect').classList.toggle('hidden', !isSub);
    $('campChannelInput').classList.toggle('hidden', isSub);
    $('campChannelVerifyGroup').classList.toggle('hidden', !isSub);
    $('targetUrlGroup').classList.toggle('hidden', isSub);
    $('campChannelLabel').textContent = isSub ? 'Канал (только подтверждённые)' : '@username канала';
    renderChannelSelect();
  }

  // Пополнение баланса AC и расчёт бонусов (+5% / +10% / +15%)
  function calcDepositBonusPct(ac) {
    if (ac >= 50000) return 15;
    if (ac >= 15000) return 10;
    if (ac >= 5000) return 5;
    return 0;
  }

  function updateDepositCalc() {
    const raw = Number($('customDepositAcInput')?.value || state.depositAc || 500);
    const baseAc = Math.max(100, Math.floor(raw));
    state.depositAc = baseAc;

    const bonusPct = calcDepositBonusPct(baseAc);
    const bonusAc = Number(((baseAc * bonusPct) / 100).toFixed(2));
    const totalAc = Number((baseAc + bonusAc).toFixed(2));
    const starsNeeded = Math.max(1, Math.ceil(baseAc / 2));

    $('depositTotalPreview').textContent = `${fmtNum(totalAc)} AC`;
    $('depositBonusBadge').textContent = `+${bonusPct}% бонус (+${fmtNum(bonusAc)} AC)`;
    $('depositStarsEquiv').textContent = `≈ ${fmtNum(starsNeeded)} ⭐️ / ${fmtNum(baseAc)} ₽`;

    document.querySelectorAll('.deposit-pkg').forEach((btn) => {
      btn.classList.toggle('active', Number(btn.getAttribute('data-ac')) === baseAc);
    });
  }

  // Партнёрская шкала 10% -> 15% -> 20%
  function getPartnerTierInfo(turnoverAc) {
    const tVal = Number(turnoverAc || 0);
    if (tVal >= 50000) {
      return {
        percent: 20,
        tierName: state.lang === 'ru' ? '20% · Уровень 3 (Магнат)' : '20% · Tier 3 (Tycoon)',
        nextTarget: null,
        progressPct: 100,
        remText: state.lang === 'ru' ? 'Максимальная ставка 20% достигнута!' : 'Max 20% rate unlocked!',
      };
    }
    if (tVal >= 15000) {
      const pct = Math.min(100, Math.round(((tVal - 15000) / (50000 - 15000)) * 100));
      const rem = Math.max(0, 50000 - tVal);
      return {
        percent: 15,
        tierName: state.lang === 'ru' ? '15% · Уровень 2 (Профи)' : '15% · Tier 2 (Pro)',
        nextTarget: 50000,
        progressPct: pct,
        remText: state.lang === 'ru' ? `До 20% осталось: ${fmtNum(rem)} AC` : `${fmtNum(rem)} AC left until 20%`,
      };
    }
    const pct = Math.min(100, Math.round((tVal / 15000) * 100));
    const rem = Math.max(0, 15000 - tVal);
    return {
      percent: 10,
      tierName: state.lang === 'ru' ? '10% · Уровень 1 (Старт)' : '10% · Tier 1 (Start)',
      nextTarget: 15000,
      progressPct: pct,
      remText: state.lang === 'ru' ? `До 15% осталось: ${fmtNum(rem)} AC` : `${fmtNum(rem)} AC left until 15%`,
    };
  }

  function renderPartnerUI() {
    const turnover = Number(state.advertiser.partner_turnover_ac || 0);
    const tier = getPartnerTierInfo(turnover);
    const totalEarned = Number((turnover * (tier.percent / 100)).toFixed(2));
    const claimed = Number(state.advertiser.partner_claimed_ac || 0);
    const claimable = Number(Math.max(0, totalEarned - claimed).toFixed(2));

    $('partnerRateDisplay').textContent = tier.tierName;
    $('partnerTurnoverDisplay').textContent =
      tier.nextTarget ? `${fmtNum(turnover)} / ${fmtNum(tier.nextTarget)} AC` : `${fmtNum(turnover)} AC`;
    $('partnerTierProgressBar').style.width = `${tier.progressPct}%`;
    $('partnerNextTierHint').textContent = tier.remText;
    $('claimableBonusValue').textContent = `${fmtNum(claimable)} AC`;

    const noCh = $('noChannelNotice');
    const statsBox = $('connectedChannelStats');
    const top3Badge = $('top3Badge');

    if (state.channel) {
      noCh.classList.add('hidden');
      statsBox.classList.remove('hidden');
      $('partnerChannelTitle').textContent =
        `${singleAt(state.channel.channel_title) || formatUsername(state.channel.channel_username)} (${formatUsername(state.channel.channel_username)})`;
      const rankNum = state.channelRank || '—';
      $('chRankValue').textContent = rankNum === '—' ? '#—' : `#${rankNum}`;
      $('chMembersValue').textContent = fmtNum(state.channel.members_count || 0);
      const estIncomePerHour = Math.round(Number(state.channel.members_count || 0) * 0.15 + Number(state.channel.total_turnover || 0) * 0.02);
      $('chIncomeHourValue').textContent = `${fmtNum(estIncomePerHour)} ◈/ч`;
      $('partnerInviteLinkInput').value = `https://t.me/${BOT_USERNAME}/bunker?startapp=league_${state.channel.id}`;

      if (typeof rankNum === 'number' && rankNum >= 1 && rankNum <= 3) {
        top3Badge.classList.remove('hidden');
      } else {
        top3Badge.classList.add('hidden');
      }
    } else {
      noCh.classList.remove('hidden');
      statsBox.classList.add('hidden');
      top3Badge.classList.add('hidden');
    }
  }

  function updateBalanceDisplays() {
    const bal = Number(state.advertiser.ads_balance || 0);
    $('headerBalanceValue').textContent = fmtNum(bal);
    $('balanceTabAmount').textContent = fmtNum(bal);
    const refCount = Number(state.advertiser.ref_count || 0);
    const refEarned = fmtNum(Number(state.advertiser.ref_ac_earned || 0));
    $('refRewardStats').textContent = state.lang === 'ru'
      ? `Рефералов: ${refCount} · Получено: ${refEarned} AC`
      : `Referrals: ${refCount} · Earned: ${refEarned} AC`;
    updateCampaignCalcAndPreview();
  }

  // Вызов серверных API-маршрутов Vercel (всегда с подписанным initData)
  async function callApi(endpoint, payload = {}) {
    const resp = await fetch(endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...payload, initData }),
    });
    const data = await resp.json().catch(() => ({}));
    if (!resp.ok || !data.ok) {
      const code = data.error || `HTTP_${resp.status}`;
      let message = data.message || errText(code);
      if (/permission denied/i.test(String(code))) {
        message = 'Ошибка прав доступа к базе данных. Выполните supabase_fix.sql в Supabase SQL Editor.';
      }
      const err = new Error(message);
      err.code = code;
      throw err;
    }
    return data;
  }

  // Единое состояние кабинета с сервера: баланс, заказы (живой прогресс), пополнения, канал, VIP-занятость, is_admin
  let stateLoading = null;
  async function loadAdsState(silent = false, reconcile = false) {
    if (!initData) {
      if (!silent) showToast(errText('MISSING_INIT_DATA'), 'error');
      return false;
    }
    if (stateLoading) return stateLoading;
    stateLoading = (async () => {
      try {
        const res = await callApi('/api/ads-state', { reconcile: Boolean(reconcile) });
        state.isAdmin = Boolean(res.is_admin);
        state.advertiser = { ...state.advertiser, ...(res.advertiser || {}) };
        state.orders = res.orders || [];
        state.deposits = res.deposits || [];
        state.channel = res.channel || null;
        state.channelRank = res.channel_rank || null;
        state.myChannels = res.my_channels || [];
        state.summary = res.summary || {};
        state.network = res.network || null;
        state.showcase = res.showcase || null;
        state.gateways = res.gateways || { yookassa: false, robokassa: true };
        state.bookedVipRanges = (res.booked_vip || [])
          .map((r) => ({ start: Date.parse(r.start), end: Date.parse(r.end) }))
          .filter((r) => Number.isFinite(r.start) && Number.isFinite(r.end));
        applyAdminVisibility();
        updateBalanceDisplays();
        renderPartnerUI();
        renderOrdersList();
        renderOrdersSummary();
        renderDepositsList();
        renderNetworkStats();
        renderChannelSelect();
        renderShowcase();
        renderPaymentMethods();
        return true;
      } catch (err) {
        if (!silent) showToast(err.message, 'error');
        return false;
      } finally {
        stateLoading = null;
      }
    })();
    return stateLoading;
  }

  async function loadLeagueState() {
    await loadAdsState(true);
  }

  // Запуск кампании (/api/create-campaign.js): списание AC и мгновенная запись в game_tasks / game_vip_banner
  async function handleCampaignSubmit(e) {
    e.preventDefault();
    const calc = getCampaignDraftCalculation();
    const sched = getScheduledStart();
    const title = $('campTitleInput').value.trim();
    const description = $('campDescInput').value.trim();
    const tgChannel = state.tariff === 'tg_channel_sub' ? $('campChannelSelect').value : formatUsername($('campChannelInput').value);
    const targetUrl = $('campUrlInput').value.trim();
    const erid = $('campEridInput').value.trim();

    if (state.tariff === 'tg_channel_sub' && !tgChannel) {
      showToast(errText('CHANNEL_NOT_VERIFIED'), 'error');
      return;
    }
    if (isScheduleRequired() && !sched.ms) {
      showToast(errText('SCHEDULED_AT_REQUIRED'), 'error');
      return;
    }
    if (!sched.immediate && sched.ms && sched.ms < Date.now() - 60 * 1000) {
      showToast(errText('SCHEDULED_IN_PAST'), 'error');
      return;
    }
    if (state.tariff === 'vip_banner' && checkVipDateConflict(calc.vipStartMs, calc.vipEndMs)) {
      showToast(errText('VIP_DATES_ALREADY_BOOKED'), 'error');
      return;
    }
    if (Number(state.advertiser.ads_balance || 0) < calc.totalCost) {
      showToast(errText('INSUFFICIENT_ADS_BALANCE'), 'error');
      return;
    }

    const btn = $('launchCampaignBtn');
    btn.disabled = true;

    try {
      const res = await callApi('/api/create-campaign', {
        campaign_type: calc.tariff,
        title,
        description,
        tg_channel: tgChannel,
        target_url: targetUrl,
        erid,
        region: calc.region,
        audience: calc.audience,
        premium_only: calc.premiumOnly,
        bid_multiplier: calc.bidMultiplier,
        target_count: calc.targetCount,
        vip_days: calc.vipDays,
        scheduled_at: sched.immediate ? null : sched.iso,
      });

      if (res.advertiser) {
        state.advertiser = { ...state.advertiser, ...res.advertiser };
        updateBalanceDisplays();
      }
      if (res.status === 'queued') {
        showToast(
          state.lang === 'ru'
            ? 'Заказ в очереди: все 10 мест витрины заняты ставками выше. Он войдёт в игру, как только место освободится.'
            : 'Queued: all 10 showcase slots are taken by higher bids. It goes live as soon as a slot frees up.',
          'gold'
        );
      } else if (res.status === 'scheduled') {
        showToast(
          state.lang === 'ru'
            ? `Кампания запланирована на ${fmtDateTime(res.order?.scheduled_at)}`
            : `Campaign scheduled for ${fmtDateTime(res.order?.scheduled_at)}`,
          'gold'
        );
      } else {
        showToast(
          state.lang === 'ru' ? 'Кампания запущена в «Крипто-Бункере»!' : 'Campaign is live in Crypto Bunker!',
          'gold'
        );
      }
      $('campaignForm').reset();
      updateTariffUI();
      updateCampaignCalcAndPreview();
      switchTab('orders');
    } catch (err) {
      showToast(err.message, 'error');
      loadAdsState(true);
    } finally {
      btn.disabled = false;
    }
  }

  // Проверка канала в Лиге Синдикатов (/api/verify-league-channel.js)
  async function handleVerifyChannel() {
    const raw = $('channelUsernameInput').value.trim();
    if (!raw) {
      showToast(errText('INVALID_CHANNEL_USERNAME'), 'error');
      return;
    }

    const btn = $('verifyChannelBtn');
    btn.disabled = true;
    try {
      const res = await callApi('/api/verify-league-channel', { channel_username: raw });
      state.channel = res.channel;
      state.channelRank = res.channel_rank || null;
      if (res.partner) {
        state.advertiser.partner_turnover_ac = res.partner.turnover_ac;
        state.advertiser.partner_claimed_ac = res.partner.claimed_ac;
      }
      renderPartnerUI();
      showToast(
        state.lang === 'ru' ? 'Канал проверен и подключён в Лигу Синдикатов!' : 'Channel verified and joined the Syndicate League!',
        'gold'
      );
      loadAdsState(true);
    } catch (err) {
      showToast(err.message, 'error');
    } finally {
      btn.disabled = false;
    }
  }

  // Перевод партнёрского бонуса на баланс AC (/api/claim-partner-bonus.js)
  async function handleClaimPartnerBonus() {
    const btn = $('claimPartnerBonusBtn');
    btn.disabled = true;
    try {
      const res = await callApi('/api/claim-partner-bonus', {});
      if (res.advertiser) {
        state.advertiser = { ...state.advertiser, ...res.advertiser };
      }
      updateBalanceDisplays();
      renderPartnerUI();
      showToast(`Начислено +${fmtNum(res.claimed_now_ac)} AC на баланс!`, 'gold');
    } catch (err) {
      showToast(err.message, 'error');
    } finally {
      btn.disabled = false;
    }
  }

  // Оплата через Telegram Stars (/api/create-stars-invoice.js) — единственный активный способ
  let payingStars = false;
  async function handlePayWithStars() {
    if (payingStars) return;
    payingStars = true;
    const buttons = ['payStarsBtn', 'payStarsFromSbpBtn', 'payStarsFromCryptoBtn'].map($).filter(Boolean);
    buttons.forEach((b) => (b.disabled = true));
    try {
      const res = await callApi('/api/create-stars-invoice', { base_ac: state.depositAc });
      if (tg?.openInvoice && res.invoice_link) {
        tg.openInvoice(res.invoice_link, (status) => {
          if (status === 'paid') {
            showToast(
              state.lang === 'ru' ? 'Оплата Stars прошла! Баланс обновится автоматически.' : 'Stars payment received! Balance updates automatically.',
              'gold'
            );
            [1500, 4000, 8000, 15000].forEach((ms) => setTimeout(() => loadAdsState(true), ms));
          } else if (status === 'cancelled') {
            showToast(state.lang === 'ru' ? 'Оплата отменена' : 'Payment cancelled', 'info');
          } else {
            showToast(`${state.lang === 'ru' ? 'Статус оплаты' : 'Payment status'}: ${status}`, 'info');
          }
          loadAdsState(true);
        });
      } else if (res.invoice_link) {
        window.open(res.invoice_link, '_blank');
      }
    } catch (err) {
      showToast(err.message, 'error');
    } finally {
      payingStars = false;
      buttons.forEach((b) => (b.disabled = false));
    }
  }

  // ───────── СБП / Карта (Robokassa) и TON ─────────
  function openExternal(url) {
    if (!url) return;
    if (tg?.openLink) tg.openLink(url);
    else window.open(url, '_blank');
  }

  async function copyText(val, okMsg) {
    if (!val) return;
    try {
      await navigator.clipboard?.writeText(val);
      showToast(okMsg, 'gold');
    } catch (_) {
      showToast(val, 'info');
    }
  }

  function renderPaymentMethods() {
    const on = ROBOKASSA_SOON || state.gateways?.robokassa !== false;
    $('sbpNotice')?.classList.toggle('hidden', on);
    $('sbpPayBox')?.classList.toggle('hidden', !on);
    const btn = $('paySbpBtn');
    btn?.classList.toggle('is-soon', ROBOKASSA_SOON);
    btn?.setAttribute('aria-disabled', String(ROBOKASSA_SOON));
    $('paySbpSoonBadge')?.classList.toggle('hidden', !ROBOKASSA_SOON);
  }

  async function handlePayRobokassa() {
    if (ROBOKASSA_SOON) {
      showToast(
        state.lang === 'ru'
          ? 'Оплата картой и СБП проходит финальную активацию — используйте Telegram Stars или пополнение через менеджера'
          : 'Card and SBP payments are in final activation — use Telegram Stars or top up via the manager',
        'info'
      );
      return;
    }
    const btn = $('paySbpBtn');
    if (btn) btn.disabled = true;
    try {
      const res = await callApi('/api/create-robokassa-payment', { base_ac: state.depositAc });
      if (!res.pay_url) throw new Error('ROBOKASSA_CREATE_FAILED');
      if (tg?.openLink) tg.openLink(res.pay_url);
      else window.open(res.pay_url, '_blank');
      showToast(
        state.lang === 'ru' ? 'Откройте страницу оплаты. AC начислятся автоматически.' : 'Complete the payment on the opened page. AC will be credited automatically.',
        'info'
      );
      [5000, 15000, 30000, 60000, 120000].forEach((ms) => setTimeout(() => loadAdsState(true, true), ms));
    } catch (err) {
      showToast(err.message, 'error');
    } finally {
      if (btn) btn.disabled = false;
    }
  }

  let tonPollTimer = null;
  function stopTonPolling() {
    if (tonPollTimer) clearInterval(tonPollTimer);
    tonPollTimer = null;
  }

  async function handleCreateTon() {
    const btn = $('createTonBtn');
    btn.disabled = true;
    try {
      const res = await callApi('/api/ton-payment', { action: 'create', base_ac: state.depositAc });
      state.tonPayment = res;
      $('tonPaymentBox').classList.remove('hidden');
      $('tonAmountText').textContent = `${res.ton_amount} TON  →  +${fmtNum(res.total_ac)} AC`;
      $('tonAddressInput').value = res.address;
      $('tonMemoInput').value = res.memo;
      $('tonStatusText').textContent = `Платёж действителен до ${fmtDateTime(res.expires_at)}. Обязательно укажите комментарий (memo).`;
      stopTonPolling();
      tonPollTimer = setInterval(() => {
        if (!state.tonPayment || Date.now() > Date.parse(state.tonPayment.expires_at) + 10 * 60 * 1000) stopTonPolling();
        else handleVerifyTon(true);
      }, 20000);
    } catch (err) {
      showToast(err.message, 'error');
    } finally {
      btn.disabled = false;
    }
  }

  async function handleVerifyTon(silent = false) {
    if (!state.tonPayment) {
      if (!silent) showToast(state.lang === 'ru' ? 'Сначала создайте платёж' : 'Create a payment first', 'error');
      return;
    }
    const btn = $('verifyTonBtn');
    if (!silent) btn.disabled = true;
    try {
      const res = await callApi('/api/ton-payment', { action: 'verify', deposit_id: state.tonPayment.deposit_id });
      stopTonPolling();
      state.tonPayment = null;
      $('tonPaymentBox').classList.add('hidden');
      showToast(
        res.already_paid
          ? state.lang === 'ru' ? 'Платёж уже зачтён' : 'Payment already credited'
          : `${state.lang === 'ru' ? 'Платёж найден! Начислено' : 'Payment found! Credited'} +${fmtNum(res.total_ac)} AC`,
        'gold'
      );
      loadAdsState(true);
    } catch (err) {
      if (err.code === 'TON_PAYMENT_NOT_FOUND') {
        $('tonStatusText').textContent = errText('TON_PAYMENT_NOT_FOUND');
        if (!silent) showToast(errText('TON_PAYMENT_NOT_FOUND'), 'info');
      } else if (!silent) {
        showToast(err.message, 'error');
      }
    } finally {
      if (!silent) btn.disabled = false;
    }
  }

  async function handleCampaignChannelVerify() {
    const raw = $('campChannelVerifyInput').value.trim();
    if (!raw) {
      showToast(errText('INVALID_CHANNEL_USERNAME'), 'error');
      return;
    }
    const btn = $('campChannelVerifyBtn');
    btn.disabled = true;
    try {
      const res = await callApi('/api/verify-league-channel', { channel_username: raw });
      $('campChannelVerifyInput').value = '';
      await loadAdsState(true);
      $('campChannelSelect').value = res.channel.channel_username;
      showToast(state.lang === 'ru' ? 'Канал подтверждён и подключён в Лигу!' : 'Channel verified and joined the League!', 'gold');
    } catch (err) {
      showToast(err.message, 'error');
    } finally {
      btn.disabled = false;
    }
  }

  // ───────── Заказы ─────────
  function renderOrdersList() {
    const container = $('ordersListContainer');
    if (!container) return;
    if (!state.orders.length) {
      container.innerHTML = '<div class="card empty-state">Пока нет кампаний. Создайте первую во вкладке «Кампании».</div>';
      return;
    }

    container.innerHTML = state.orders
      .map((o) => {
        const isTask = o.campaign_type === 'tg_channel_sub' || o.campaign_type === 'link_visit';
        const target = Math.max(1, Number(o.target_count || 1));
        const done = Math.min(target, Number(o.completed_count || 0));
        const pct = Math.min(100, Math.round((done / target) * 100));
        const canStop = ['active', 'queued', 'scheduled', 'paused', 'pending_moderation'].includes(o.status);
        const startsLater = o.status === 'scheduled' && o.scheduled_at;
        const pillText = startsLater
          ? `${statusText('scheduled')} · ${fmtDateTime(o.scheduled_at)}`
          : statusText(o.status);

        let progressBlock = '';
        if (isTask) {
          progressBlock = `
            <div>
              <div class="label-row" style="margin-bottom:4px">
                <span class="field-label">Выполнено: ${fmtNum(done)} / ${fmtNum(target)}</span>
                <span class="field-label">${pct}%</span>
              </div>
              <div class="progress-track">
                <div class="progress-fill" style="width:${pct}%"></div>
              </div>
            </div>`;
        } else if (o.campaign_type === 'vip_banner') {
          const s = o.vip_start_at || o.scheduled_at;
          progressBlock = `<div class="item-meta"><span>🕒 ${fmtDateTime(s)} — ${fmtDateTime(o.vip_end_at)}</span></div>`;
        } else if (o.campaign_type === 'syndicate_post') {
          progressBlock = `<div class="item-meta"><span>🕒 ${
            o.published_at ? `Опубликовано ${fmtDateTime(o.published_at)}` : `Публикация: ${fmtDateTime(o.scheduled_at)}`
          }</span></div>`;
        }

        return `
          <div class="item-card">
            <div class="item-top">
              <div class="item-title">${escapeHtml(singleAt(o.title))}</div>
              <span class="status-pill status-${escapeHtml(o.status)}">${escapeHtml(pillText)}</span>
            </div>
            <div class="item-meta">
              <span>${escapeHtml(TYPE_TEXTS[state.lang]?.[o.campaign_type] || o.campaign_type)}</span>
              <span>${fmtNum(o.total_cost_ac)} AC</span>
              <span>🌍 ${escapeHtml(o.region || 'WORLD')}</span>
              ${audienceLabel(o.audience, o.premium_only) ? `<span>${audienceLabel(o.audience, o.premium_only)}</span>` : ''}
              ${Number(o.refunded_ac || 0) > 0 ? `<span>↩ ${fmtNum(o.refunded_ac)} AC</span>` : ''}
              <span>Создана: ${fmtDateTime(o.created_at)}</span>
              ${o.scheduled_at ? `<span>Старт: ${fmtDateTime(o.scheduled_at)}</span>` : ''}
            </div>
            ${progressBlock}
            ${
              canStop
                ? `<div class="item-actions">
                    <button type="button" class="danger-btn" data-stop-order="${escapeHtml(o.id)}">Остановить и вернуть остаток${
                      Number(o.refundable_ac) > 0 ? ` (~${fmtNum(o.refundable_ac)} AC)` : ''
                    }</button>
                   </div>`
                : ''
            }
          </div>
        `;
      })
      .join('');
  }

  async function loadOrders() {
    renderOrdersList();
    await loadAdsState(true);
  }

  async function handleStopOrder(orderId) {
    const order = state.orders.find((o) => String(o.id) === String(orderId));
    const refund = order ? fmtNum(order.refundable_ac) : '0';
    const ok = await askConfirm(
      state.lang === 'ru'
        ? `Остановить кампанию и вернуть ~${refund} AC на баланс? Действие необратимо.`
        : `Stop the campaign and refund ~${refund} AC? This cannot be undone.`
    );
    if (!ok) return;
    const res = await callApi('/api/stop-order', { order_id: orderId });
    if (res.advertiser) state.advertiser = { ...state.advertiser, ...res.advertiser };
    updateBalanceDisplays();
    showToast(
      state.lang === 'ru'
        ? `Кампания остановлена. Возвращено: +${fmtNum(res.refunded_ac)} AC`
        : `Campaign stopped. Refunded: +${fmtNum(res.refunded_ac)} AC`,
      'gold'
    );
    await loadAdsState(true);
  }

  function renderDepositsList() {
    const listEl = $('myDepositsList');
    if (!listEl) return;
    const items = state.deposits.filter((d) => d.status !== 'pending' || Date.now() - Date.parse(d.created_at || 0) < 3600 * 1000);
    if (!items.length) {
      listEl.innerHTML = '<div class="empty-state">Заявок на пополнение пока нет.</div>';
      return;
    }
    listEl.innerHTML = items
      .map(
        (d) => `
          <div class="item-card">
            <div class="item-top">
              <div class="item-title">+${fmtNum(d.total_ac)} AC (${escapeHtml(String(d.method || '').toUpperCase())})</div>
              <span class="status-pill status-${escapeHtml(d.status)}">${escapeHtml(statusText(d.status))}</span>
            </div>
            <div class="item-meta">
              <span>База: ${fmtNum(d.base_ac)} AC</span>
              <span>Бонус: +${d.bonus_percent || 0}%</span>
              <span>${fmtDateTime(d.created_at)}</span>
            </div>
          </div>
        `
      )
      .join('');
  }

  async function loadMyDeposits() {
    renderDepositsList();
  }

  // ───────── Админ-панель (доступ подтверждает сервер по initData) ─────────
  async function loadAdminDashboard() {
    if (!state.isAdmin) return;
    try {
      const res = await callApi('/api/admin-action', { action: 'dashboard' });
      state.adminData = {
        analytics: res.analytics,
        deposits: res.deposits || [],
        orders: res.orders || [],
        channels: res.channels || [],
        vip_banners: res.vip_banners || [],
      };
      renderAdminSubpanels();
    } catch (err) {
      showToast(err.message, 'error');
    }
  }

  function adminOrderButtons(o) {
    const live = ['active', 'queued', 'scheduled', 'paused', 'pending_moderation'].includes(o.status);
    if (!live) return '';
    const id = escapeHtml(o.id);
    const pauseBtn =
      o.status === 'paused'
        ? `<button type="button" class="secondary-btn small-btn" data-admin-act="resume" data-id="${id}">▶ Продолжить</button>`
        : `<button type="button" class="secondary-btn small-btn" data-admin-act="pause" data-id="${id}">⏸ Пауза</button>`;
    const postBtn =
      o.campaign_type === 'syndicate_post'
        ? `<button type="button" class="primary-btn compact-btn" data-admin-act="post_done" data-id="${id}">✅ Опубликовано</button>`
        : '';
    return `
      <div class="item-actions">
        ${postBtn}
        ${pauseBtn}
        <button type="button" class="danger-btn" data-admin-act="stop_auto" data-id="${id}">⏹ Стоп + возврат остатка</button>
        <button type="button" class="danger-btn" data-admin-act="stop_full" data-id="${id}">⏹ Стоп + полный возврат</button>
        <button type="button" class="danger-btn" data-admin-act="stop_none" data-id="${id}">⏹ Стоп без возврата</button>
      </div>`;
  }

  function adminOrderCard(o) {
    const isTask = o.campaign_type === 'tg_channel_sub' || o.campaign_type === 'link_visit';
    const target = Math.max(1, Number(o.target_count || 1));
    return `
      <div class="item-card">
        <div class="item-top">
          <div class="item-title">${escapeHtml(singleAt(o.title))}</div>
          <span class="status-pill status-${escapeHtml(o.status)}">${escapeHtml(statusText(o.status))}</span>
        </div>
        <div class="item-meta">
          <span>${escapeHtml(TYPE_TEXTS.ru[o.campaign_type] || o.campaign_type)}</span>
          <span>User ${escapeHtml(o.advertiser_id)}</span>
          <span>${fmtNum(o.total_cost_ac)} AC</span>
          <span>🌍 ${escapeHtml(o.region || 'WORLD')}</span>
          ${isTask ? `<span>${fmtNum(o.completed_count || 0)} / ${fmtNum(target)}</span>` : ''}
          ${o.scheduled_at ? `<span>🕒 ${fmtDateTime(o.scheduled_at)}</span>` : ''}
          ${o.tg_channel ? `<span>${escapeHtml(formatUsername(o.tg_channel))}</span>` : ''}
          ${o.target_url ? `<span>${escapeHtml(o.target_url)}</span>` : ''}
        </div>
        ${adminOrderButtons(o)}
      </div>`;
  }

  function renderAdminSubpanels() {
    const depEl = $('adminDepositsList');
    const ordEl = $('adminOrdersList');
    const anaEl = $('adminAnalyticsContainer');
    const allEl = $('adminAllOrdersList');
    const vipEl = $('adminVipList');
    const postsEl = $('adminPostsList');

    const pendingDeps = state.adminData.deposits.filter((d) => d.status === 'pending' && d.method !== 'stars');
    depEl.innerHTML = pendingDeps.length
      ? pendingDeps
          .map(
            (d) => `
              <div class="item-card">
                <div class="item-top">
                  <div class="item-title">User ${escapeHtml(d.user_id)} · +${fmtNum(d.total_ac)} AC (${escapeHtml(d.method)})</div>
                  <span class="status-pill status-pending">${escapeHtml(statusText(d.status))}</span>
                </div>
                <div class="item-meta">
                  <span>База: ${fmtNum(d.base_ac)} AC (+${d.bonus_percent || 0}%)</span>
                  ${d.payment_proof ? `<span>Чек: ${escapeHtml(d.payment_proof)}</span>` : ''}
                  ${d.tx_hash ? `<span>TX: ${escapeHtml(d.tx_hash)}</span>` : ''}
                </div>
                <div class="item-actions">
                  <button type="button" class="primary-btn compact-btn" data-admin-approve-dep="${escapeHtml(d.id)}">✅ Подтвердить и начислить AC</button>
                  <button type="button" class="danger-btn" data-admin-reject-dep="${escapeHtml(d.id)}">❌ Отклонить</button>
                </div>
              </div>
            `
          )
          .join('')
      : '<div class="card empty-state">Ожидающих заявок СБП / Crypto нет.</div>';

    const pendingOrds = state.adminData.orders.filter((o) => o.status === 'pending_moderation');
    ordEl.innerHTML = pendingOrds.length
      ? pendingOrds
          .map(
            (o) => `
              <div class="item-card">
                <div class="item-top">
                  <div class="item-title">${escapeHtml(singleAt(o.title))}</div>
                  <span class="status-pill status-pending_moderation">Модерация</span>
                </div>
                <div class="item-meta">
                  <span>Тип: ${escapeHtml(o.campaign_type)}</span>
                  <span>Бюджет: ${fmtNum(o.total_cost_ac)} AC</span>
                  <span>🌍 ${escapeHtml(o.region)}</span>
                  ${o.tg_channel ? `<span>Канал: ${escapeHtml(formatUsername(o.tg_channel))}</span>` : ''}
                  ${o.target_url ? `<span>URL: ${escapeHtml(o.target_url)}</span>` : ''}
                </div>
                <div class="item-actions">
                  <button type="button" class="primary-btn compact-btn" data-admin-approve-ord="${escapeHtml(o.id)}">✅ Одобрить и запустить в игру</button>
                  <button type="button" class="danger-btn" data-admin-reject-ord="${escapeHtml(o.id)}">❌ Отклонить с возвратом AC</button>
                </div>
              </div>
            `
          )
          .join('')
      : '<div class="card empty-state">Новые кампании запускаются мгновенно — на модерации ничего нет. Остановить любую можно во вкладке «Все кампании».</div>';

    const a = state.adminData.analytics || {};
    const box = (label, value, cls = '') => `
          <div class="stat-box">
            <div class="stat-label">${label}</div>
            <div class="stat-value ${cls}">${value}</div>
          </div>`;
    anaEl.innerHTML = `
      <div class="card">
        <div class="field-label">Касса BUNKER ADS</div>
        <div class="stats-grid">
          ${box('Оборот Stars', `${fmtNum(a.stars || 0)} AC`, 'gold-text')}
          ${box('Оборот СБП', `${fmtNum(a.sbp || 0)} AC`, 'gold-text')}
          ${box('Оборот Crypto', `${fmtNum(a.crypto || 0)} AC`, 'gold-text')}
        </div>
        <div class="stats-grid">
          ${box('Всего пополнено', `${fmtNum(a.total_ac || 0)} AC`, 'gold-text')}
          ${box('Потрачено на рекламу', `${fmtNum(a.ads_spent_ac || 0)} AC`, 'gold-text')}
          ${box('Остатки на балансах', `${fmtNum(a.ads_balances_ac || 0)} AC`)}
        </div>
        <div class="stats-grid">
          ${box('Активных кампаний', fmtNum(a.orders_live_count || 0), 'emerald-text')}
          ${box('Рекламодателей', fmtNum(a.advertisers_count || 0))}
          ${box('Каналов в Лиге', fmtNum(a.connected_channels_count || 0))}
        </div>
        <div class="field-label top-gap">Игра «Крипто-Бункер»</div>
        <div class="stats-grid">
          ${box('Игроков всего', fmtNum(a.game_players || 0), 'emerald-text')}
          ${box('Активны за 24 ч', fmtNum(a.game_players_24h || 0), 'emerald-text')}
          ${box('Заданий выполнено', fmtNum(a.game_tasks_completed || 0))}
        </div>
        <div class="stats-grid">
          ${box('Активных заданий', fmtNum(a.active_tasks_count || 0), 'emerald-text')}
          ${box('VIP в эфире', fmtNum(a.vip_live_now || 0), 'gold-text')}
          ${box('Витрина контрактов', `${fmtNum(a.showcase_active || 0)} / 10 (+${fmtNum(a.showcase_queued || 0)} в очереди)`, 'emerald-text')}
        </div>
      </div>
    `;

    allEl.innerHTML = state.adminData.orders.length
      ? state.adminData.orders.map(adminOrderCard).join('')
      : '<div class="card empty-state">Кампаний пока нет.</div>';

    const banners = state.adminData.vip_banners || [];
    vipEl.innerHTML = banners.length
      ? banners
          .map((b) => {
            const live = b.is_active !== false;
            return `
              <div class="item-card">
                <div class="item-top">
                  <div class="item-title">${escapeHtml(singleAt(b.title))}</div>
                  <span class="status-pill status-${live ? 'active' : 'stopped'}">${live ? 'Активен' : 'Снят'}</span>
                </div>
                <div class="item-meta">
                  <span>🕒 ${fmtDateTime(b.starts_at)} — ${fmtDateTime(b.expires_at || b.ends_at)}</span>
                  <span>${b.ad_order_id ? 'Оплаченный заказ' : 'Ручной закреп'}</span>
                  ${b.target_url ? `<span>${escapeHtml(b.target_url)}</span>` : ''}
                </div>
                ${
                  live
                    ? `<div class="item-actions">
                        <button type="button" class="danger-btn" data-admin-vip-off="${escapeHtml(b.id)}" data-refund="auto">⏹ Снять (возврат остатка)</button>
                        <button type="button" class="danger-btn" data-admin-vip-off="${escapeHtml(b.id)}" data-refund="none">⏹ Снять без возврата</button>
                      </div>`
                    : ''
                }
              </div>`;
          })
          .join('')
      : '<div class="card empty-state">VIP-слотов пока нет.</div>';

    const posts = state.adminData.orders.filter((o) => o.campaign_type === 'syndicate_post');
    postsEl.innerHTML = posts.length
      ? posts.map(adminOrderCard).join('')
      : '<div class="card empty-state">Заказов на посты в канале Синдиката нет.</div>';
  }

  async function adminCall(action, payload = {}) {
    const res = await callApi('/api/admin-action', { action, ...payload });
    return res;
  }

  async function handleAdminLookup() {
    const ident = $('adminUserIdInput').value.trim();
    const info = $('adminUserInfo');
    if (!ident) {
      showToast(errText('INVALID_USER_ID'), 'error');
      return;
    }
    const res = await adminCall('lookup_user', { user: ident });
    if (!res.advertiser) {
      info.textContent = `ID ${res.user_id}: профиль рекламодателя будет создан автоматически при первой операции.`;
      return;
    }
    info.textContent = `ID ${res.user_id} · ${formatUsername(res.advertiser.username) || '—'} · Баланс: ${fmtNum(res.advertiser.ads_balance)} AC · Пополнено: ${fmtNum(
      res.advertiser.total_topped_up_ac
    )} AC`;
  }

  // Сумма со знаком: положительная — начисление, отрицательная — списание
  async function handleAdminAdjust() {
    const raw = $('adminUserIdInput').value.trim();
    const ident = /^\d+$/.test(raw) ? raw : formatUsername(raw);
    const amount = Number($('adminAmountInput').value.trim().replace(',', '.'));
    const note = $('adminNoteInput').value.trim();
    if (!ident) return showToast(errText('INVALID_USER_ID'), 'error');
    if (!Number.isFinite(amount) || amount === 0) return showToast(errText('INVALID_AMOUNT'), 'error');

    const btn = $('adminAdjustBtn');
    if (btn.disabled) return;
    btn.disabled = true; // защита от повторного начисления двойным нажатием
    try {
      const ok = await askConfirm(`${amount > 0 ? 'Начислить' : 'Списать'} ${fmtNum(Math.abs(amount))} AC: ${ident}?`);
      if (!ok) return;
      const res = await adminCall('adjust_balance', { user: ident, amount_ac: amount, note });
      showToast(
        `${amount > 0 ? 'Начислено' : 'Списано'} ${fmtNum(Math.abs(Number(res.applied_ac ?? amount)))} AC${
          res.clamped ? ' (весь остаток)' : ''
        }. Новый баланс ${res.user_id}: ${fmtNum(res.balance_after)} AC`,
        'gold'
      );
      $('adminAmountInput').value = '';
      await handleAdminLookup();
      if (res.user_id === currentUserId) loadAdsState(true);
    } finally {
      btn.disabled = false;
    }
  }

  function updateAdminPubForm() {
    const type = $('adminPubType').value;
    const isSub = type === 'tg_channel_sub';
    const isLink = type === 'link_visit';
    const isVip = type === 'vip_banner';
    const isPost = type === 'syndicate_post';
    const needsSchedule = isVip || isPost;

    $('adminPubChannelGroup').classList.toggle('hidden', !isSub);
    $('adminPubUrlGroup').classList.toggle('hidden', isSub);
    $('adminPubCountGroup').classList.toggle('hidden', isPost);
    $('adminPubCountLabel').textContent = isVip ? 'Длительность (дней)' : 'Количество выполнений';
    $('adminPubRewardGroup').classList.toggle('hidden', !(isSub || isLink));
    $('adminPubBidGroup').classList.toggle('hidden', isPost);

    $('adminPubNowToggle').classList.toggle('hidden', needsSchedule);
    const showStart = needsSchedule || !$('adminPubNow').checked;
    $('adminPubStartInput').classList.toggle('hidden', !showStart);
    if (showStart && !$('adminPubStartInput').value) {
      $('adminPubStartInput').value = toLocalInputValue(new Date(Math.ceil((Date.now() + 30 * 60 * 1000) / 600000) * 600000));
    }
  }

  // Бесплатный запуск от имени админа: сразу в game_tasks / game_vip_banner, без списания AC
  async function handleAdminPublish() {
    const type = $('adminPubType').value;
    const needsSchedule = type === 'vip_banner' || type === 'syndicate_post';
    const immediate = $('adminPubNow').checked && !needsSchedule;
    let scheduledAt = null;
    if (!immediate) {
      const v = $('adminPubStartInput').value;
      if (!v) return showToast(errText('SCHEDULED_AT_REQUIRED'), 'error');
      scheduledAt = new Date(v).toISOString();
    }
    const count = Number($('adminPubCountInput').value || 1);
    const ok = await askConfirm('Опубликовать в игру бесплатно (AC не списываются)?');
    if (!ok) return;
    const res = await adminCall('admin_publish', {
      campaign_type: type,
      title: singleAt($('adminPubTitleInput').value.trim()),
      description: singleAt($('adminPubDescInput').value.trim()),
      target_url: $('adminPubUrlInput').value.trim(),
      tg_channel: formatUsername($('adminPubChannelInput').value),
      target_count: count,
      vip_days: count,
      reward_credits: Number($('adminPubRewardInput').value || 0),
      bid_multiplier: Number($('adminPubBidInput').value || 1),
      scheduled_at: scheduledAt,
    });
    showToast(
      res.status === 'queued'
        ? 'Опубликовано: в очереди, войдёт в игру при освобождении места'
        : res.status === 'scheduled'
        ? 'Опубликовано: запланировано на указанное время'
        : 'Опубликовано в игре бесплатно!',
      'gold'
    );
    ['adminPubTitleInput', 'adminPubDescInput', 'adminPubUrlInput', 'adminPubChannelInput'].forEach((id) => ($(id).value = ''));
    await loadAdminDashboard();
  }

  async function handleAdminAction(target) {
    const act = target.dataset.adminAct;
    const id = target.dataset.id;
    if (act === 'pause' || act === 'resume') {
      await adminCall(act === 'pause' ? 'pause_order' : 'resume_order', { order_id: id });
      showToast(act === 'pause' ? 'Кампания поставлена на паузу' : 'Кампания возобновлена', 'info');
    } else if (act === 'post_done') {
      await adminCall('mark_post_published', { order_id: id });
      showToast('Пост отмечен как опубликованный', 'gold');
    } else if (act === 'stop_auto' || act === 'stop_full' || act === 'stop_none') {
      const mode = act.replace('stop_', '');
      const label = { auto: 'с возвратом неиспользованного остатка', full: 'с ПОЛНЫМ возвратом', none: 'БЕЗ возврата AC' }[mode];
      if (!(await askConfirm(`Остановить кампанию ${label}?`))) return;
      const r = await adminCall('stop_order', { order_id: id, refund: mode });
      showToast(`Остановлена. Возвращено: ${fmtNum(r.refunded_ac)} AC`, 'info');
    }
    await loadAdminDashboard();
  }

  function bindEvents() {
    $('langSwitchBtn').addEventListener('click', () => {
      state.lang = state.lang === 'ru' ? 'en' : 'ru';
      applyTranslations();
    });

    document.querySelectorAll('.nav-item').forEach((btn) => {
      btn.addEventListener('click', () => switchTab(btn.getAttribute('data-tab')));
    });

    $('adminHeaderBtn').addEventListener('click', () => switchTab('admin'));
    $('headerBalancePill').addEventListener('click', () => switchTab('balance'));

    document.querySelectorAll('.tariff-card').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.tariff = btn.getAttribute('data-tariff');
        updateTariffUI();
        updateCampaignCalcAndPreview();
      });
    });

    document.querySelectorAll('.pkg-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.vipDays = Number(btn.getAttribute('data-vip-days') || 1);
        document.querySelectorAll('.pkg-btn').forEach((b) => b.classList.toggle('active', b === btn));
        updateCampaignCalcAndPreview();
      });
    });

    [
      'campTitleInput',
      'campDescInput',
      'campVolumeInput',
      'campScheduleInput',
      'campStartNowCheck',
      'campRegionSelect',
      'campAudienceSelect',
      'bidBoostRange',
      'campEridInput',
    ].forEach((id) => {
      $(id)?.addEventListener('input', updateCampaignCalcAndPreview);
      $(id)?.addEventListener('change', updateCampaignCalcAndPreview);
    });
    $('campStartNowCheck').addEventListener('change', () => {
      updateScheduleUI();
      updateCampaignCalcAndPreview();
    });

    $('campaignForm').addEventListener('submit', handleCampaignSubmit);
    $('verifyChannelBtn').addEventListener('click', handleVerifyChannel);
    $('campChannelVerifyBtn').addEventListener('click', handleCampaignChannelVerify);
    $('paySbpBtn').addEventListener('click', handlePayRobokassa);
    $('createTonBtn').addEventListener('click', handleCreateTon);
    $('verifyTonBtn').addEventListener('click', () => handleVerifyTon(false));
    $('openTonLinkBtn').addEventListener('click', () => openExternal(state.tonPayment?.tonkeeper_link));
    $('copyTonAddressBtn').addEventListener('click', () => copyText($('tonAddressInput').value, 'Адрес скопирован'));
    $('copyTonMemoBtn').addEventListener('click', () => copyText($('tonMemoInput').value, 'Memo скопирован'));
    $('claimPartnerBonusBtn').addEventListener('click', handleClaimPartnerBonus);
    ['payStarsBtn', 'payStarsFromSbpBtn', 'payStarsFromCryptoBtn'].forEach((id) => {
      $(id)?.addEventListener('click', handlePayWithStars);
    });

    document.querySelectorAll('.deposit-pkg').forEach((btn) => {
      btn.addEventListener('click', () => {
        const ac = Number(btn.getAttribute('data-ac') || 500);
        $('customDepositAcInput').value = String(ac);
        state.depositAc = ac;
        updateDepositCalc();
      });
    });

    $('customDepositAcInput').addEventListener('input', updateDepositCalc);

    document.querySelectorAll('.method-tab').forEach((tab) => {
      tab.addEventListener('click', () => {
        const m = tab.getAttribute('data-method');
        state.depositMethod = m;
        document.querySelectorAll('.method-tab').forEach((tEl) => tEl.classList.toggle('active', tEl === tab));
        document.querySelectorAll('.method-panel').forEach((pEl) => pEl.classList.toggle('active', pEl.id === `method-${m}`));
      });
    });

    $('copyInviteLinkBtn').addEventListener('click', async () => {
      const val = $('partnerInviteLinkInput').value;
      if (!val) return;
      try {
        await navigator.clipboard?.writeText(val);
        showToast('Партнёрская ссылка скопирована!', 'gold');
      } catch (_) {
        showToast(val, 'info');
      }
    });

    $('adminPubType').addEventListener('change', updateAdminPubForm);
    $('adminPubNow').addEventListener('change', updateAdminPubForm);
    $('refreshOrdersBtn').addEventListener('click', loadOrders);
    $('refreshAdminBtn').addEventListener('click', loadAdminDashboard);

    document.querySelectorAll('.admin-subtab').forEach((btn) => {
      btn.addEventListener('click', () => {
        const sub = btn.getAttribute('data-subtab');
        document.querySelectorAll('.admin-subtab').forEach((b) => b.classList.toggle('active', b === btn));
        document.querySelectorAll('.admin-subpanel').forEach((p) => p.classList.toggle('active', p.id === `adminSubpanel-${sub}`));
      });
    });

    // Делегирование кликов (заказы + админка) с обработкой ошибок
    $('mainContent').addEventListener('click', async (e) => {
      const target = e.target.closest('button');
      if (!target) return;

      try {
        if (target.dataset.stopOrder) {
          await handleStopOrder(target.dataset.stopOrder);
        } else if (target.dataset.adminApproveDep) {
          await adminCall('approve_deposit', { deposit_id: target.dataset.adminApproveDep });
          showToast('Заявка на пополнение подтверждена!', 'gold');
          await loadAdminDashboard();
        } else if (target.dataset.adminRejectDep) {
          await adminCall('reject_deposit', { deposit_id: target.dataset.adminRejectDep });
          showToast('Заявка отклонена', 'info');
          await loadAdminDashboard();
        } else if (target.dataset.adminApproveOrd) {
          await adminCall('approve_order', { order_id: target.dataset.adminApproveOrd });
          showToast('Кампания одобрена и запущена в игру!', 'gold');
          await loadAdminDashboard();
        } else if (target.dataset.adminRejectOrd) {
          await adminCall('reject_order', { order_id: target.dataset.adminRejectOrd });
          showToast('Кампания отклонена, AC возвращены', 'info');
          await loadAdminDashboard();
        } else if (target.dataset.adminAct) {
          await handleAdminAction(target);
        } else if (target.dataset.adminVipOff) {
          const refund = target.dataset.refund || 'auto';
          if (!(await askConfirm('Снять VIP-закреп с эфира?'))) return;
          await adminCall('vip_deactivate', { banner_id: target.dataset.adminVipOff, refund });
          showToast('VIP-закреп снят', 'info');
          await loadAdminDashboard();
        } else if (target.id === 'adminLookupBtn') {
          await handleAdminLookup();
        } else if (target.id === 'adminAdjustBtn') {
          await handleAdminAdjust();
        } else if (target.id === 'adminPubBtn') {
          await handleAdminPublish();
        }
      } catch (err) {
        showToast(err.message, 'error');
        if (state.activeTab === 'orders') loadAdsState(true);
      }
    });
  }

  // Старт приложения
  initHeaderUser();
  bindEvents();
  applyTranslations();
  updateBalanceDisplays();
  updateAdminPubForm();
  renderPaymentMethods();

  // Профиль только через сервер (/api/get-profile создаёт запись в advertisers service_role-ключом)
  async function loadProfile() {
    if (!initData) {
      showToast(errText('MISSING_INIT_DATA'), 'error');
      return;
    }
    try {
      const res = await callApi('/api/get-profile', {});
      state.isAdmin = Boolean(res.is_admin);
      state.advertiser = { ...state.advertiser, ...(res.advertiser || {}) };
      state.gateways = res.gateways || state.gateways;
      applyAdminVisibility();
      updateBalanceDisplays();
      renderPartnerUI();
      renderPaymentMethods();
    } catch (err) {
      showToast(err.message, 'error');
    }
  }
  loadProfile().finally(() => loadAdsState(true));
})();

/* ===== «Правила и соглашения»: модальное окно с двумя вкладками (самодостаточный блок) ===== */
(() => {
  // ВРЕМЕННО СКРЫТО (вернуть в п. 5.2 после активации):
  // 5.2. Исполнитель: Юрганов Максим Андреевич, ИНН 590205739467 (плательщик налога на профессиональный доход в соответствии с ФЗ-422). Связь с поддержкой: @CryptoBunkerGameBot.
  const LEGAL_TABS = [
    {
      id: 'terms',
      title: 'Пользовательское соглашение',
      text: `1. Общие положения
1.1. Настоящее Пользовательское соглашение (далее — «Соглашение») является официальной публичной офертой (в соответствии со ст. 437 Гражданского кодекса Российской Федерации) Администрации программного комплекса Telegram Mini Apps «Крипто-Бункер» (@CryptoBunkerGameBot) и «BUNKER ADS & PARTNERS» (далее — «Сервис») и определяет условия использования Сервиса любым физическим или юридическим лицом (далее — «Пользователь»).
1.2. Начиная использование Сервиса, нажимая кнопки запуска, пополнения баланса или размещения рекламных материалов, Пользователь подтверждает, что полностью ознакомился, понял и безоговорочно принимает все условия настоящего Соглашения (акцепт оферты по ст. 438 ГК РФ).
1.3. Для использования платных функций Сервиса Пользователь подтверждает, что обладает необходимой дееспособностью в соответствии с законодательством страны своего резидентства и правилами мессенджера Telegram (в том числе согласием законных представителей, если это требуется по закону).

2. Статус игровых и рекламных единиц (Важное правовое уведомление)
2.1. Сервис «Крипто-Бункер» носит исключительно развлекательный игровой характер. Внутриигровые единицы («Кредиты ◈», игровые баллы «$BNKR», уровни, бусты и виртуальные объекты) являются нематериальными элементами игрового процесса (цифровым контентом), не являются денежными средствами, электронной валютой, ценными бумагами, цифровыми финансовыми активами или криптовалютой в понимании законодательства РФ (включая ФЗ-259) и международного права, не имеют денежной стоимости за пределами Сервиса и не подлежат обратному обмену на фиатную валюту.
2.2. Рекламные баллы «AC» (Ad Credits) в кабинете «BUNKER ADS & PARTNERS» являются единицами учёта предоплаченного объёма рекламных и информационных услуг по продвижению Telegram-каналов и ресурсов Пользователя внутри экосистемы Сервиса.

3. Порядок оказания услуг и расчётов
3.1. Администрация предоставляет Пользователю доступ к игровому функционалу, а также оказывает услуги по размещению информационных и рекламных материалов (заданий, баннеров, публикаций) в соответствии с выбранными Пользователем тарифами и параметрами кампании.
3.2. Оплата платных цифровых услуг и рекламных размещений осуществляется через официальные платёжные сервисы (Robokassa — СБП и банковские карты РФ, а также официальный платёжный шлюз Telegram Stars). Услуга по активации цифрового контента или запуску рекламной кампании считается оказанной в полном объёме в момент зачисления соответствующего цифрового функционала / рекламных единиц на учётную запись Пользователя.
3.3. Возврат неиспользованного остатка рекламных баллов «AC» при досрочной остановке рекламной кампании производится автоматически на внутренний рекламный баланс Пользователя в Сервисе. Возврат денежных средств за уже оказанные услуги и активированный цифровой контент не производится, за исключением случаев, прямо предусмотренных императивными нормами применимого законодательства.

4. Правила размещения рекламных материалов (для «BUNKER ADS & PARTNERS»)
4.1. Пользователь (Рекламодатель) несёт полную юридическую ответственность за содержание и законность продвигаемых им Telegram-каналов, ботов, сайтов и текстов в соответствии с Федеральным законом РФ «О рекламе» № 38-ФЗ и применимым международным правом.
4.2. Категорически запрещено продвижение ресурсов, содержащих: мошенничество, финансовые пирамиды, вредоносное ПО, запрещённые вещества, оружие, материалы экстремистского характера, контент 18+, азартные игры без лицензии, а также любую информацию, запрещённую к распространению на территории РФ или нарушающую правила Telegram.
4.3. Администрация вправе без предварительного уведомления приостановить или удалить рекламную кампанию, нарушающую п. 4.2 настоящего Соглашения, при обнаружении нарушений или по требованию уполномоченных органов.

5. Ограничение ответственности
5.1. Сервис предоставляется по принципу «как есть» («AS IS»). Администрация не гарантирует бесперебойную работу сторонних сервисов (включая Telegram, платёжные шлюзы и провайдеров связи) и не несёт ответственности за косвенные убытки Пользователя.
5.2. Связь с Исполнителем и поддержка в Telegram: @CryptoBunkerGameBot.`,
    },
    {
      id: 'privacy',
      title: 'Политика конфиденциальности',
      text: `1. Общие положения
1.1. Настоящая Политика конфиденциальности разработана в соответствии с Федеральным законом РФ от 27.07.2006 № 152-ФЗ «О персональных данных», а также с учётом принципов Общего регламента по защите данных Европейского союза (GDPR) и правил Telegram Mini Apps.

2. Какие данные мы обрабатываем
2.1. Сервис не запрашивает паспортные данные, пароли или реквизиты банковских карт напрямую. При запуске мини-приложения через официальный Telegram WebApp API автоматически передаются и обрабатываются только следующие технические данные профиля Telegram:
— уникальный числовой идентификатор пользователя (Telegram User ID);
— публичное имя пользователя (@username), имя и фамилия профиля (если указаны пользователем в настройках Telegram);
— код языка интерфейса Telegram (language_code);
— технические данные игровой активности, статистику выполненных заданий, историю рекламных кампаний и статусы транзакций пополнения.

3. Цели и правовые основания обработки данных
3.1. Обработка данных осуществляется исключительно для:
— идентификации учётной записи Пользователя и сохранения игрового/рекламного прогресса;
— расчёта статистики, рейтинга Лиги Синдикатов и исполнения рекламных заказов;
— проведения и подтверждения платежей через официальных платёжных операторов (Robokassa, Telegram Stars);
— предотвращения мошенничества, накруток и нарушений правил Сервиса.

4. Передача данных третьим лицам и права Пользователя
4.1. Администрация не продаёт и не передаёт персональные данные Пользователей третьим лицам, за исключением случаев передачи технических идентификаторов заказа платёжным операторам (Robokassa, Telegram) исключительно в объёме, необходимом для проведения оплаты, а также по законному требованию уполномоченных государственных органов.
4.2. Хранение данных осуществляется с применением современных технических средств защиты и шифрования. Пользователь вправе запросить информацию о своих данных или их удаление, направив обращение через официального бота поддержки @CryptoBunkerGameBot.`,
    },
  ];

  let legalRoot = null;
  let legalActive = 'terms';

  function ensureLegalStyles() {
    if (document.getElementById('legalModalStyles')) return;
    const st = document.createElement('style');
    st.id = 'legalModalStyles';
    st.textContent = `
      .lg-backdrop{position:fixed;inset:0;z-index:99999;display:flex;align-items:flex-end;justify-content:center;
        padding:calc(var(--header-top-offset,14px) + 8px) 10px calc(env(safe-area-inset-bottom,0px) + 10px);
        background:rgba(3,8,6,.78);backdrop-filter:blur(6px);-webkit-backdrop-filter:blur(6px);}
      .lg-card{width:100%;max-width:560px;max-height:100%;display:flex;flex-direction:column;overflow:hidden;
        background:linear-gradient(180deg,#0d1a16 0%,#08120f 100%);border:1px solid rgba(16,185,129,.38);
        border-radius:18px;box-shadow:0 18px 50px rgba(0,0,0,.6),0 0 30px rgba(16,185,129,.12);color:#ecfdf5;
        font-family:'Inter',-apple-system,BlinkMacSystemFont,sans-serif;}
      .lg-head{display:flex;align-items:center;justify-content:space-between;gap:10px;padding:14px 14px 10px 16px;}
      .lg-head h3{margin:0;font-size:16px;font-weight:700;color:#34d399;}
      .lg-close{flex:0 0 auto;width:34px;height:34px;border-radius:10px;border:1px solid rgba(16,185,129,.35);
        background:rgba(16,185,129,.08);color:#ecfdf5;font-size:16px;cursor:pointer;}
      .lg-tabs{display:flex;gap:8px;padding:0 14px 10px;}
      .lg-tab{flex:1 1 0;padding:9px 8px;border-radius:11px;border:1px solid rgba(16,185,129,.22);
        background:rgba(16,185,129,.05);color:#94a3b8;font-size:12px;font-weight:600;cursor:pointer;line-height:1.25;}
      .lg-tab.active{background:rgba(16,185,129,.18);border-color:rgba(52,211,153,.6);color:#ecfdf5;}
      .lg-body{overflow-y:auto;-webkit-overflow-scrolling:touch;padding:4px 16px 18px;font-size:13px;line-height:1.55;color:#cbd5e1;}
      .lg-body h4{margin:16px 0 6px;font-size:14px;font-weight:700;color:#fbbf24;}
      .lg-body p{margin:0 0 8px;}
      .lg-body p.lg-li{padding-left:14px;}
    `;
    document.head.appendChild(st);
  }

  function renderLegalBody() {
    const body = legalRoot.querySelector('.lg-body');
    const tab = LEGAL_TABS.find((t) => t.id === legalActive) || LEGAL_TABS[0];
    body.textContent = '';
    tab.text.split('\n').forEach((line) => {
      const s = line.trim();
      if (!s) return;
      if (/^\d+\.\s/.test(s)) {
        const h = document.createElement('h4');
        h.textContent = s;
        body.appendChild(h);
        return;
      }
      const p = document.createElement('p');
      if (s.startsWith('—')) p.className = 'lg-li';
      p.textContent = s;
      body.appendChild(p);
    });
    body.scrollTop = 0;
    legalRoot.querySelectorAll('.lg-tab').forEach((b) => b.classList.toggle('active', b.dataset.tab === legalActive));
  }

  function closeLegal() {
    if (!legalRoot) return;
    legalRoot.remove();
    legalRoot = null;
    document.body.style.overflow = '';
    document.removeEventListener('keydown', onLegalKey);
  }

  function onLegalKey(e) {
    if (e.key === 'Escape') closeLegal();
  }

  function openLegal(tabId) {
    if (legalRoot) closeLegal();
    ensureLegalStyles();
    legalActive = tabId || 'terms';
    legalRoot = document.createElement('div');
    legalRoot.className = 'lg-backdrop';
    legalRoot.setAttribute('role', 'dialog');
    legalRoot.setAttribute('aria-modal', 'true');
    legalRoot.innerHTML =
      '<div class="lg-card">' +
      '<div class="lg-head"><h3>Правила и соглашения</h3><button type="button" class="lg-close" aria-label="Закрыть">✕</button></div>' +
      '<div class="lg-tabs">' +
      LEGAL_TABS.map((t) => `<button type="button" class="lg-tab" data-tab="${t.id}">${t.title}</button>`).join('') +
      '</div><div class="lg-body"></div></div>';
    legalRoot.addEventListener('click', (e) => {
      if (e.target === legalRoot) closeLegal();
    });
    legalRoot.querySelector('.lg-close').addEventListener('click', closeLegal);
    legalRoot.querySelectorAll('.lg-tab').forEach((b) =>
      b.addEventListener('click', () => {
        legalActive = b.dataset.tab;
        renderLegalBody();
      })
    );
    document.body.appendChild(legalRoot);
    document.body.style.overflow = 'hidden';
    document.addEventListener('keydown', onLegalKey);
    renderLegalBody();
  }

  window.openLegalModal = openLegal;
  document.addEventListener('click', (e) => {
    const trigger = e.target && e.target.closest ? e.target.closest('[data-open-legal]') : null;
    if (trigger) {
      e.preventDefault();
      openLegal();
    }
  });
})();
