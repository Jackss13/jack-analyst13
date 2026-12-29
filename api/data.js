/**
 * Jack Analyst — Metadata Cabang Olahraga
 * Data demo telah dihapus sepenuhnya; aplikasi hanya menampilkan
 * pertandingan REAL-TIME dari feed live dan analisis kustom buatan pengguna.
 */

const SPORTS_META = {
  all: { id: 'all', name: 'Semua', icon: 'grid' },
  football: { id: 'football', name: 'Sepak Bola', icon: 'ball' },
  basketball: { id: 'basketball', name: 'Basket', icon: 'hoop' },
  hockey: { id: 'hockey', name: 'Hoki Es', icon: 'puck' },
  tennis: { id: 'tennis', name: 'Tenis', icon: 'racket' },
  badminton: { id: 'badminton', name: 'Badminton', icon: 'shuttle' },
  esports: { id: 'esports', name: 'Esports', icon: 'gamepad' },
};

const INITIAL_MATCHES = [];
const INITIAL_HISTORY = [];

window.SPORTS_META = SPORTS_META;
window.INITIAL_MATCHES = INITIAL_MATCHES;
window.INITIAL_HISTORY = INITIAL_HISTORY;
