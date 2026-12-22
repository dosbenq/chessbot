// Lesson 3: the English Opening, as White (#290).
// 1.c4 e5 2.Nc3 Nf6 3.Nf3 Nc6 4.g3 d5 5.cxd5 Nxd5 6.Bg2 Nb6 7.O-O Be7 8.d3 O-O.
import { green, red, amber, ring } from '../marks.js';

export default {
  id: 'english-opening',
  title: 'English Opening',
  side: 'white',
  minutes: 7,
  blurb: 'Control the centre from the side and put the bishop on the long diagonal. Flexible and hard to prepare against.',
  openingId: 'white-english-opening',
  steps: [
    {
      moves: [],
      say: "Today we learn the English Opening. This is the position where it starts. White does not build the centre with pawns at first. It controls it from the side, and the bishop on f1 will get a very good diagonal.",
    },
    {
      moves: ['c4'],
      say: '1.c4. The pawn controls d5, one of the most important central squares, without putting a pawn in the middle yet.',
      marks: [green('c4', 'd5', 'w')],
    },
    {
      moves: ['e5'],
      say: 'Black takes space in the centre at once with 1...e5. The English is a Sicilian Defense with the colours reversed, and White is a move ahead.',
      marks: [ring('e5', 'green', 'b')],
    },
    {
      moves: [],
      say: 'Your turn. Develop the knight that adds control of d5.',
      ask: {
        answers: [
          { san: 'Nc3', say: '2.Nc3 develops a piece and controls d5 and b5.' },
          { san: 'Nf3', alt: true, say: '2.Nf3 is a good move too, and it often transposes. I will play 2.Nc3 so we keep an eye on d5.' },
        ],
        nudge: 'The knight on b1 can go to c3, where it works together with the c4 pawn.',
        marks: [green('c3', 'd5', 'w')],
      },
    },
    {
      moves: ['Nf6'],
      say: 'Black develops with 2...Nf6, which controls the squares d5 and e4.',
      marks: [green('f6', 'e4', 'b')],
    },
    {
      moves: [],
      say: 'Your turn. Develop the other knight so that it attacks the pawn on e5.',
      ask: {
        answers: [{ san: 'Nf3', say: '3.Nf3 attacks e5. Now Black has to decide how to defend it.' }],
        nudge: 'Which square lets the knight on g1 attack the pawn on e5?',
        marks: [green('f3', 'e5', 'w')],
      },
    },
    {
      moves: [],
      say: 'Black can answer three ways. 3...Nc6 is the main move: it defends with a developing move. 3...e4 kicks the knight, but the pawn can become a target. 3...d6 also defends. Use the buttons below to see the two side lines on the board, then come back to the lesson.',
      marks: [green('b8', 'c6', 'b'), amber('e5', 'e4', 'b'), amber('d7', 'd6', 'b')],
      previews: [
        {
          label: 'See 3...d6',
          moves: ['d6'],
          say: 'This is 3...d6. The good side: the pawn on e5 is defended. The bad side: the pawn on d6 shuts in the bishop on f8. The red arrow stops at that pawn, so the bishop can only go to e7.',
          marks: [red('f8', 'd6', 'b'), green('d6', 'e5', 'b')],
        },
        {
          label: 'See 3...e4',
          moves: ['e4'],
          say: 'This is 3...e4. The pawn attacks the knight on f3, so White must move it, for example 4.Nd4. The pawn has gained space, but it has left home and can become a target.',
          marks: [red('e4', 'f3', 'b'), green('f3', 'd4', 'w')],
        },
      ],
    },
    {
      moves: ['Nc6'],
      say: 'Black chooses the main move, 3...Nc6. The pawn on e5 is defended and a piece came out.',
      marks: [green('c6', 'e5', 'b')],
    },
    {
      moves: [],
      say: 'Your turn. Get ready to put the bishop on its long diagonal. Which pawn move opens the square g2?',
      ask: {
        answers: [{ san: 'g3', say: '4.g3. Now the bishop from f1 can go to g2, where it looks down the long diagonal.' }],
        nudge: 'It is a fianchetto: the pawn in front of the bishop steps forward one square.',
        marks: [green('f1', 'g2', 'w')],
      },
    },
    {
      moves: ['d5'],
      say: 'Black strikes with 4...d5, attacking the pawn on c4. This is a typical reversed Sicilian fight over the centre.',
      marks: [green('d5', 'c4', 'b')],
    },
    {
      moves: ['cxd5', 'Nxd5'],
      say: 'White takes, and Black recaptures with the knight. The knight on d5 stands in the centre, and Black may take on c3 at some point.',
      marks: [ring('d5', 'amber', 'b'), amber('d5', 'c3', 'b')],
    },
    {
      moves: [],
      say: 'Your turn. Develop the bishop on its fianchetto square, where it looks down the long diagonal.',
      ask: {
        answers: [{ san: 'Bg2', say: '6.Bg2. The bishop sits on the long diagonal and the king will soon be safe behind it. The knight on f3 blocks the diagonal for now; it opens up once that knight moves.' }],
        nudge: 'g3 made room. The bishop on f1 goes to g2.',
        marks: [ring('g2', 'green', 'w'), green('g2', 'f3', 'w')],
      },
    },
    {
      moves: ['Nb6', 'O-O'],
      say: 'Black retreats the knight to b6. It keeps the pieces on the board, and from b6 it eyes c4 and d5 instead of allowing an exchange on d5. White castles: the king is safe and the rook is ready.',
      marks: [ring('g1', 'green', 'w'), amber('b6', 'c4', 'b')],
    },
    {
      moves: ['Be7'],
      say: 'Black develops the bishop with 7...Be7 and plans to castle. Your turn. Control e4 and free the bishop on c1 with a calm pawn move.',
      ask: {
        answers: [{ san: 'd3', say: '8.d3. A solid move: it controls e4 and opens the diagonal of the bishop on c1.' }],
        nudge: 'The pawn on d2 takes one step forward, making room for the bishop on c1.',
        marks: [green('c1', 'h6', 'w')],
      },
    },
    {
      moves: ['O-O'],
      say: 'Black castles. Both kings are safe and the fight goes on in the centre. The ideas to remember: control d5 from the side, fianchetto the bishop, castle early.',
    },
  ],
};
