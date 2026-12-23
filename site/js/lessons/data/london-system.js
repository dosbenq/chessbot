// Lesson 4: the London System, as White (#290).
// 1.d4 d5 2.Bf4 Nf6 3.e3 e6 4.Nf3 Bd6 5.Bg3 O-O 6.Nbd2 c5 7.c3 Nc6 8.Bd3.
import { green, red, amber, ring } from '../marks.js';

export default {
  id: 'london-system',
  title: 'London System',
  side: 'white',
  minutes: 6,
  blurb: 'One set-up that works against almost everything: bishop out first, then a solid pawn triangle.',
  openingId: 'white-london-system',
  steps: [
    {
      moves: [],
      say: 'Today: the London System. It is a set-up opening. You play the same moves in most games, so there is very little to memorise and a lot to understand.',
    },
    {
      moves: ['d4'],
      say: '1.d4. The queen guards the pawn, and the bishop on c1 now has a free diagonal. Remember this bishop, it is the star of the lesson.',
      marks: [green('c1', 'g5', 'w')],
    },
    {
      moves: ['d5'],
      say: 'Black replies 1...d5, the most common answer.',
      marks: [ring('d5', 'green', 'b')],
    },
    {
      moves: [],
      say: 'Your turn. Here is the signature move: bring the bishop from c1 out, outside the pawn chain, before you play e3.',
      ask: {
        answers: [{ san: 'Bf4', say: '2.Bf4. The bishop leaves the c1 corner and eyes c7 and the whole diagonal.' }],
        nudge: 'Bring out the bishop on c1 to the square that looks at the other side of the board: f4.',
        marks: [green('f4', 'c7', 'w')],
      },
    },
    {
      moves: ['Nf6'],
      say: 'Black develops 2...Nf6.',
      marks: [green('f6', 'e4', 'b')],
    },
    {
      moves: [],
      say: 'Your turn. Now the pawn. Which move supports d4 and opens the bishop on f1?',
      ask: {
        answers: [{ san: 'e3', say: '3.e3. Notice the order: bishop first, then e3. If the pawn had come first, the bishop would be stuck behind it.' }],
        nudge: 'The pawn on e2 takes one step forward. It supports d4 and opens f1.',
        marks: [green('f1', 'd3', 'w')],
      },
    },
    {
      moves: [],
      say: 'Black has several ways to go on. 3...e6 is solid, but it shuts in the bishop on c8. 3...c5 attacks d4 at once. Use the buttons below to see 3...c5 on the board, and the trick to watch for after it, then come back to the lesson.',
      marks: [green('e7', 'e6', 'b'), amber('c7', 'c5', 'b')],
      previews: [
        {
          label: 'See 3...c5',
          moves: ['c5'],
          say: 'This is 3...c5. It attacks the pawn on d4 at once. White has good answers: c3 supports the pawn, and Nf3 develops a piece. The queen cannot go to b6 yet, because the pawn on c7 used to stand in its way. Now that pawn has moved.',
          marks: [red('c5', 'd4', 'b'), amber('d8', 'b6', 'b')],
        },
        {
          label: 'See ...Qb6',
          moves: ['c5', 'Nf3', 'Qb6'],
          say: 'After 3...c5 4.Nf3 comes 4...Qb6. With the bishop gone from c1, nothing guards b2. White answers with Qc1, b3 or Nc3.',
          marks: [red('b6', 'b2', 'b'), ring('b2', 'red', 'w')],
        },
      ],
    },
    {
      moves: ['e6', 'Nf3'],
      say: 'Black plays 3...e6, and White develops with 4.Nf3. The knight also controls e5.',
      marks: [green('f3', 'e5', 'w')],
    },
    {
      moves: ['Bd6'],
      say: 'Black plays 4...Bd6, offering a trade of bishops. Do you want it? You usually keep your active bishop.',
      ask: {
        answers: [
          { san: 'Bg3', say: '5.Bg3. The bishop steps back and stays on the diagonal. If Black takes, hxg3 opens the h-file for the rook.' },
          { san: 'Bxd6', alt: true, say: 'A trade is playable: 5.Bxd6 Qxd6. But the London bishop is worth keeping, so I will retreat it to g3.' },
        ],
        nudge: 'The bishop on f4 is attacked. Retreat it one square along the diagonal, to the kingside.',
        marks: [green('g3', 'd6', 'w')],
      },
    },
    {
      moves: ['O-O'],
      say: 'Black castles. Your turn: the last knight. In the London the c-pawn will go to c3, so which square is best for the knight on b1?',
      ask: {
        answers: [{ san: 'Nbd2', say: '6.Nbd2. The knight leaves c3 free for the pawn and supports e4 and can go to f3 after the other knight has moved on.' }],
        nudge: 'The knight on b1 goes to d2, keeping c3 free for the c-pawn.',
        marks: [green('d2', 'e4', 'w')],
      },
    },
    {
      moves: ['c5'],
      say: 'Black hits the centre with 6...c5. The pawn on d4 needs support: use the pawn that is still at home on c2.',
      ask: {
        answers: [{ san: 'c3', say: '7.c3. Now d4 is solid, and the pawns on c3, d4 and e3 make the typical London triangle.' }],
        nudge: 'The c2 pawn takes one step forward and protects d4.',
        marks: [green('c3', 'd4', 'w')],
      },
    },
    {
      moves: ['Nc6'],
      say: 'Black adds another attacker with 7...Nc6. Your turn: bring the bishop out to its best square, from where it aims at the king.',
      ask: {
        answers: [
          { san: 'Bd3', say: '8.Bd3. The bishop aims at h7 next to the castled king.' },
          { san: 'Be2', alt: true, say: '8.Be2 is safe too, but it points nowhere. I prefer 8.Bd3, which looks at the king.' },
        ],
        nudge: 'The bishop on f1 has a free diagonal now. Which square on it aims at the black king?',
        marks: [green('d3', 'h7', 'w')],
      },
    },
    {
      moves: [],
      say: 'That is the London recipe: bishop to f4, then e3, Nf3, Nbd2, c3 and Bd3. You can play it against almost anything. Know the replies ...c5 and ...Qb6, and keep your active bishop.',
    },
  ],
};
