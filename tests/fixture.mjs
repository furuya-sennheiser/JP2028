// 測試用的假行程。這個儲存庫是公開的，請不要放進真實地名或時間。
const at = (n) => ({ lat: 10 + n / 100, lng: 20 + n / 100 });
let n = 0;
const it = (id, name, kind, extra = {}) => ({ id, name, kind, ...at(n++), ...extra });

export const trip = (over = {}) => ({
  format: 'trip-pack', schema: 1, title: '測試行程', generatedAt: 1000,
  days: [
    { date: '2001-01-05', items: [
      it('a1', '甲站', 'train', { time: '08:00' }), it('a2', '乙站', 'train', { time: '08:30' }), it('a3', '乙巴士站', 'bus', { time: '09:10' }),
      it('a4', '丙湖', 'place'), it('a5', '丁食堂', 'food', { time: '12:00', timeNote: '前' }),
      it('a6', '山麓', 'cable', { time: '13:00' }), it('a7', '山麓', 'place'), it('a8', '山頂', 'cable'), it('a9', '山頂', 'place'),
      it('a10', '戊社', 'place', { backup: true }),
    ] },
    { date: '2001-01-06', items: [it('b1', 'テスト橋', 'place'), it('b2', '己旅館', 'hotel')] },
  ],
  ...over,
});
