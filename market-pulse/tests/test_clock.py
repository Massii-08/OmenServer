"""Horloge des marchés — `now` injecté, aucun accès réseau ni horloge système."""
from pulse.clock import market_state
from pulse.quotes import MarketData

# Séance fictive DAX : 09:00 → 17:30 CEST le 2026-07-28 (epoch UTC)
START = 1785222000
END = 1785252600


def _md(start=START, end=END):
    return MarketData(
        symbol="^GDAXI", name="DAX", currency="EUR", tz_name="Europe/Berlin",
        price=25000.0, prev_close=24900.0,
        regular_start=start, regular_end=end, market_time=None, candles=[],
    )


def test_open_during_session():
    st = market_state(_md(), START + 3600)
    assert st.status == "open"
    assert st.closes_at == END
    assert st.opens_at is None


def test_closed_before_session_has_opens_at():
    st = market_state(_md(), START - 1800)
    assert st.status == "closed"
    assert st.opens_at == START


def test_closed_after_session():
    st = market_state(_md(), END + 60)
    assert st.status == "closed"
    assert st.opens_at is None
    assert st.closes_at == END


def test_unknown_without_trading_period():
    st = market_state(_md(start=None, end=None), START)
    assert st.status == "unknown"


def test_local_time_uses_market_timezone():
    # 12:00 UTC le 2026-07-28 = 14:00 à Berlin (CEST) et 21:00 à Tokyo
    noon_utc = 1785240000
    assert market_state(_md(), noon_utc).local_time == "14:00"
    tokyo = _md()
    tokyo.tz_name = "Asia/Tokyo"
    assert market_state(tokyo, noon_utc).local_time == "21:00"


def test_session_hours_are_exposed_in_local_time():
    """L'heure de séance (stable) permet d'afficher « riapre alle 09:00 » sans
    inventer une DATE de réouverture (jours fériés)."""
    st = market_state(_md(), END + 60)
    assert st.status == "closed"
    assert st.opens_at is None          # on ne devine pas le jour
    assert st.session_open == "09:00"   # mais l'heure, oui
    assert st.session_close == "17:30"


def test_session_hours_absent_when_period_unknown():
    st = market_state(_md(start=None, end=None), START)
    assert st.session_open is None and st.session_close is None


# Séances « journée entière » (00:00 → 23:59) que Yahoo annonce tous les jours
# pour les marchés à terme et les cryptos, week-ends compris.
NY_SUN = (1798347600, 1798433940)      # dimanche 2026-12-27, New York
NY_TUE = (1797915600, 1798001940)      # mardi 2026-12-22, New York
UTC_SUN = (1798329600, 1798415940)     # dimanche 2026-12-27, UTC
GOLD_LAST_THU = 1798137840             # jeudi 24/12 13:44, New York


def _day_md(session, market_time, tz_name="America/New_York"):
    md = _md(start=session[0], end=session[1])
    md.tz_name, md.market_time = tz_name, market_time
    return md


def test_full_day_session_on_sunday_with_old_quote_is_closed():
    now = 1798352400                   # dimanche 01:20, New York
    st = market_state(_day_md(NY_SUN, GOLD_LAST_THU), now)
    assert st.status == "closed"
    assert st.opens_at is None
    assert st.closes_at is None
    assert st.session_open is None and st.session_close is None
    assert st.local_time == "01:20"


def test_full_day_session_with_recent_quote_is_open():
    now = 1797955200                   # mardi 11:00, New York
    st = market_state(_day_md(NY_TUE, now - 10 * 60), now)
    assert st.status == "open"


def test_full_day_session_during_daily_break_is_closed():
    now = 1797979500                   # mardi 17:45, New York
    st = market_state(_day_md(NY_TUE, now - 45 * 60), now)
    assert st.status == "closed"
    assert st.opens_at is None


def test_crypto_on_sunday_with_recent_quote_is_open():
    now = 1798352400                   # dimanche 06:20 UTC
    st = market_state(_day_md(UTC_SUN, now - 60, "UTC"), now)
    assert st.status == "open"


def test_normal_session_ignores_old_quote():
    md = _md()
    md.market_time = START - 3 * 86400
    st = market_state(md, START + 3600)
    assert st.status == "open"
    assert st.session_open == "09:00" and st.session_close == "17:30"


def test_full_day_session_without_market_time_is_unchanged():
    st = market_state(_day_md(NY_SUN, None), 1798352400)
    assert st.status == "open"
    assert st.closes_at == NY_SUN[1]
    assert st.session_open == "00:00" and st.session_close == "23:59"


def test_full_day_session_lasts_one_hour_less_when_summer_time_starts():
    start, end = 1805000400, 1805083140   # dimanche 2027-03-14, New York : 22 h 59
    st = market_state(_day_md((start, end), start - 2 * 86400), start + 3600)
    assert st.status == "closed"
