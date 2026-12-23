// Lesson 1: the Italian Game, as White (#290). 1.e4 e5 2.Nf3 Nc6 3.Bc4 Bc5 4.c3 Nf6 5.d4 exd4 6.cxd4 Bb4+ 7.Bd2 Bxd2+ 8.Nbxd2 d5.
import { green, red, amber, ring } from '../marks.js';

export default {
  id: 'italian-game',
  title: 'Italian Game',
  side: 'white',
  minutes: 6,
  blurb: 'Build the centre, bring the pieces out quickly and aim at f7. The classic first opening.',
  openingId: 'white-italian-game',
  steps: [
    {
      moves: [],
      say: "Hello, I am your coach. Today's lesson is the Italian Game. White builds a strong centre, develops fast and aims at f7, the weakest square in Black's camp. Press Next, or use the arrow keys, to go on.",
    },
    {
      moves: ['e4'],
      say: 'It starts with 1.e4. The pawn takes a share of the centre and opens two diagonals: one for the queen, one for the bishop.',
      marks: [green('d1', 'h5', 'w'), green('f1', 'a6', 'w')],
    },
    {
      moves: ['e5'],
      say: 'Black does the same with 1...e5. The centre is shared, so the fight is about who develops better.',
      marks: [ring('e5', 'green', 'b')],
    },
    {
      moves: [],
      say: 'Your turn. Develop a knight so that it attacks the pawn on e5.',
      ask: {
        answers: [{ san: 'Nf3', say: 'Yes, 2.Nf3. It brings a piece out, attacks e5 and clears the way for castling.' }],
        nudge: 'Not quite. The knight on g1 can attack e5 from f3, and it is a good square for it.',
        marks: [green('f3', 'e5', 'w')],
      },
    },
    {
      moves: [],
      say: 'Black has to look after the pawn. The best way is 2...Nc6: it defends e5 and develops a piece at the same time. Another way is 2...d6. Press the button below to see it on the board, then come back to the lesson.',
      marks: [green('b8', 'c6', 'b'), amber('d7', 'd6', 'b')],
      previews: [
        {
          label: 'See 2...d6',
          moves: ['d6'],
          say: 'This is 2...d6. The good side: it defends e5 and opens the diagonal of the bishop on c8. The bad side: the pawn on d6 now shuts in the bishop on f8. Look at the red arrow, it stops at the pawn. That bishop can only step to e7.',
          marks: [green('c8', 'g4', 'b'), red('f8', 'd6', 'b')],
        },
      ],
    },
    {
      moves: ['Nc6'],
      say: 'Black chooses the main move, 2...Nc6. Both sides have a knight out and the centre pawns are standing.',
      marks: [green('c6', 'e5', 'b')],
    },
    {
      moves: [],
      say: 'Now the move that gives the opening its name. Put the bishop on the diagonal that aims at f7.',
      ask: {
        answers: [
          { san: 'Bc4', say: 'The Italian bishop, 3.Bc4. It looks straight at f7, which only the king defends.' },
          { san: 'Bb5', alt: true, say: 'That is 3.Bb5, the Ruy Lopez: a fine opening, and a lesson of its own. Here the plan is 3.Bc4, so I will put the bishop there.' },
        ],
        nudge: 'The bishop on f1 can reach c4, and from there it looks along the diagonal at f7.',
        marks: [green('c4', 'f7', 'w'), ring('f7', 'red', 'b')],
      },
    },
    {
      moves: ['Bc5'],
      say: 'Black copies with 3...Bc5, aiming at f2. This is the Giuoco Piano, which means "quiet game" in Italian, although it often gets lively.',
      marks: [green('c5', 'f2', 'b'), ring('f2', 'red', 'w')],
    },
    {
      moves: [],
      say: 'Your turn. White wants a big pawn centre with d4. Which pawn move prepares it?',
      ask: {
        answers: [
          { san: 'c3', say: '4.c3 is the plan. The pawn supports d4, so that when White pushes it Black cannot just take it.' },
          { san: 'd3', alt: true, say: 'A good move too: 4.d3 is the quiet way, the Giuoco Pianissimo. Today I want the sharper plan, so I will play 4.c3.' },
        ],
        nudge: 'Think about what will support a pawn on d4: a pawn on c3 does. Which pawn moves there?',
        marks: [green('d2', 'd4', 'w')],
      },
    },
    {
      moves: ['Nf6'],
      say: 'Black develops with a threat: 4...Nf6 attacks the pawn on e4. White has to react in the centre.',
      marks: [green('f6', 'e4', 'b')],
    },
    {
      moves: [],
      say: 'Your turn. This is why you played c3. Strike in the centre!',
      ask: {
        answers: [{ san: 'd4', say: '5.d4! The pawn attacks both the bishop on c5 and the pawn on e5.' }],
        nudge: 'The pawn on d2 can go two squares. Which centre square does c3 now protect?',
        marks: [green('d4', 'c5', 'w'), green('d4', 'e5', 'w')],
      },
    },
    {
      moves: ['exd4', 'cxd4'],
      say: 'Black takes, and White takes back with the c-pawn. The pawns on d4 and e4 now form a broad centre: this is what c3 was for.',
      marks: [ring('d4', 'green', 'w'), ring('e4', 'green', 'w')],
    },
    {
      moves: ['Bb4+'],
      say: 'Black answers with a check, 6...Bb4+. It is annoying but harmless: White only has to pick the best way to block it.',
      marks: [red('b4', 'e1', 'b')],
    },
    {
      moves: [],
      say: 'Your turn. Block the check, and attack the bishop at the same time.',
      ask: {
        answers: [
          { san: 'Bd2', say: '7.Bd2 blocks the check with the bishop and attacks the bishop on b4. If Black trades, White recaptures with the b1 knight.' },
          { san: 'Nc3', alt: true, say: '7.Nc3 is also main-line theory, the sharp Moller Attack, but it takes more learning. Today we use the calm 7.Bd2, so let us go that way.' },
        ],
        nudge: 'You can block on d2 or on c3. The bishop from c1 reaches d2 and attacks the bishop on b4.',
        marks: [green('d2', 'b4', 'w')],
      },
    },
    {
      moves: ['Bxd2+', 'Nbxd2', 'd5'],
      say: 'Black trades bishops, White recaptures with the b1 knight, which develops a piece and keeps e4 guarded against ...d5, and Black hits back with 8...d5. The centre is challenged and the position is level. That is main-line theory! Remember the plan: develop, castle, c3 and d4.',
      marks: [green('d5', 'e4', 'b')],
    },
  ],
};
