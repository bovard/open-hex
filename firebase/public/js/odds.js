/* How much each sign in signs() counts towards winning, by number of bots. Learned from 348 four-player
   and 350 1v1 matches finished in December 2026, and checked on matches kept out of the learning */
const ODDS_W = {
  games: 698,
  2: [5.4486, 1.3446, 1.9706, 2.3125, 1.5902, 3.3251, 0.9664, 1.9264, -1.0126, -1.8495, 0.025, 4.8451, -0.9139, -0.6261, 3.1252, -0.3565, -0.901, 0.5222, 1.0646, -0.2248, 1.468, 0.1473],
  4: [4.0128, 0.4606, 2.4939, 0.8694, 1.2493, 2.6334, 2.4212, 4.3619, -3.093, -2.398, 0.0183, 4.6618, -1.0689, -1.9203, -0.5613, 0.3373, 0.2911, -2.3867, -3.1551, 2.445, 2.0816, 0.1706],
};
