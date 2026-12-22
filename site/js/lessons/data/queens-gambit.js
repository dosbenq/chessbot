// Lesson 2: the Queen's Gambit Declined, as White (#290).
// 1.d4 d5 2.c4 e6 3.Nc3 Nf6 4.Bg5 Be7 5.e3 O-O 6.Nf3 h6 7.Bh4 b6.
import { green, red, amber, ring } from '../marks.js';

export default {
  id: 'queens-gambit',
  title: "Queen's Gambit",
  side: 'white',
  minutes: 7,
  blurb: 'Offer a pawn on the c-file to win the centre. Learn the ideas behind the oldest respected opening.',
  openingId: 'white-queens-gambit',
  steps: [
    {
      moves: [],
      say: "Welcome back. Today: the Queen's Gambit. White offers a wing pawn to pull Black's d-pawn away from the centre. It is not a real sacrifice, as you will see.",
    },
    {
      moves: ['d4'],
      say: '1.d4 takes the centre. Unlike the pawn on e4, this one is already guarded by the queen, and the bishop on c1 has a diagonal now.',
      marks: [green('d1', 'd4', 'w'), green('c1', 'g5', 'w')],
    },
    {
      moves: ['d5'],
      say: 'Black answers symmetrically with 1...d5, taking a share of the centre.',
      marks: [ring('d5', 'green', 'b')],
    },
    {
      moves: [],
      say: 'Your turn. Attack the pawn on d5 with a pawn from the side. That is the Queen\'s Gambit.',
      ask: {
        answers: [{ san: 'c4', say: '2.c4! The pawn attacks d5. If Black takes it, White will win the pawn back.' }],
        nudge: 'A pawn on c4 would attack d5. Which pawn goes there?',
        marks: [green('c4', 'd5', 'w')],
      },
    },
    {
      moves: [],
      say: 'Black has three common replies. 2...e6 defends the pawn and is the main move. 2...dxc4 takes it, and White regains it with moves like e3 and Bxc4. 2...c6, the Slav, defends with a pawn as well. Use the buttons below to see the two side lines on the board, then come back to the lesson.',
      marks: [green('e7', 'e6', 'b'), amber('d5', 'c4', 'b'), amber('c7', 'c6', 'b')],
      previews: [
        {
          label: 'See 2...dxc4',
          moves: ['dxc4'],
          say: 'This is 2...dxc4, the pawn is taken. It is only a loan: White plays e3 and then wins the pawn back, for example with Bxc4. Meanwhile White gets the centre.',
          marks: [ring('c4', 'red', 'b'), green('e2', 'e3', 'w')],
        },
        {
          label: 'See 2...c6',
          moves: ['c6'],
          say: 'This is 2...c6, the Slav. The pawn defends d5, and unlike 2...e6 it leaves the bishop on c8 free. Look at the green arrow: the bishop can still come out to f5.',
          marks: [green('c6', 'd5', 'b'), green('c8', 'f5', 'b')],
        },
      ],
    },
    {
      moves: ['e6'],
      say: 'Black plays 2...e6, the Queen\'s Gambit Declined. The good side: d5 is well defended. The bad side: the bishop on c8 is now stuck behind its own pawn on e6.',
      marks: [red('c8', 'h3', 'b', { through: true })],
    },
    {
      moves: [],
      say: 'Your turn. Develop the knight that adds pressure on d5.',
      ask: {
        answers: [
          { san: 'Nc3', say: '3.Nc3 develops a piece and attacks d5 a second time.' },
          { san: 'Nf3', alt: true, say: '3.Nf3 is fine too, and often leads to the same positions. I will play 3.Nc3, the move that pressures d5 straight away.' },
        ],
        nudge: 'There are two knights. One of them goes to c3 and eyes d5.',
        marks: [green('c3', 'd5', 'w')],
      },
    },
    {
      moves: ['Nf6'],
      say: 'Black develops 3...Nf6, which defends d5 once more.',
      marks: [green('f6', 'd5', 'b')],
    },
    {
      moves: [],
      say: 'Your turn. Pin the knight on f6 to the queen. Which bishop move does it?',
      ask: {
        answers: [{ san: 'Bg5', say: '4.Bg5! The knight on f6 cannot move without exposing the queen on d8 to the bishop, and it is one of d5\'s defenders.' }],
        nudge: 'The bishop on c1 has an open diagonal. g5 sits right in front of the knight on f6.',
        marks: [green('g5', 'd8', 'w', { through: true })],
      },
    },
    {
      moves: ['Be7'],
      say: 'Black breaks the pin with 4...Be7. The bishop on f8 has now come out, because the e6 pawn opened its diagonal.',
      marks: [ring('e7', 'green', 'b')],
    },
    {
      moves: [],
      say: 'Your turn. Support the centre with a pawn move that also opens the bishop on f1.',
      ask: {
        answers: [{ san: 'e3', say: '5.e3 holds d4 and lets the bishop on f1 out.' }],
        nudge: 'The pawn on e2 can step forward to support d4 and open the f1 bishop.',
        marks: [green('f1', 'd3', 'w')],
      },
    },
    {
      moves: ['O-O', 'Nf3'],
      say: 'Black castles, and White brings out the last knight: 6.Nf3. It also watches e5, a square Black would like to use.',
      marks: [green('f3', 'e5', 'w')],
    },
    {
      moves: ['h6', 'Bh4'],
      say: 'Black asks the bishop what it wants with 6...h6. White keeps the pin with 7.Bh4 and the knight on f6 stays tied up.',
      marks: [green('h4', 'f6', 'w')],
    },
    {
      moves: ['b6'],
      say: 'Black plays 7...b6, the Tartakower setup. It prepares ...Bb7 and finally brings out the bishop that e6 had shut in.',
      marks: [green('c8', 'b7', 'b')],
    },
    {
      moves: [],
      say: 'Well done. Remember the ideas: attack d5 with c4, develop with Nc3 and Bg5, support with e3. Black has a solid position and White a little more space.',
    },
  ],
};
