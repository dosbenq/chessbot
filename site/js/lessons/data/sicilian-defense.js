// Lesson 5: the Sicilian Defense (Najdorf), as Black (#290).
// 1.e4 c5 2.Nf3 d6 3.d4 cxd4 4.Nxd4 Nf6 5.Nc3 a6 6.Be3 e5 7.Nb3 Be6 8.f3 Be7 9.Qd2 O-O 10.O-O-O.
import { green, red, amber, ring } from '../marks.js';

export default {
  id: 'sicilian-defense',
  title: 'Sicilian Defense',
  side: 'black',
  minutes: 7,
  blurb: 'Fight for the win as Black. Trade a wing pawn for a centre pawn and play on the c-file.',
  openingId: 'black-sicilian-defense',
  steps: [
    {
      moves: [],
      say: "This time you play Black, so the board is turned your way. Today's lesson is the Sicilian Defense, the sharpest answer to 1.e4. Black does not copy White. Black plays for imbalance and for a win.",
    },
    {
      moves: ['e4'],
      say: 'White starts with 1.e4, the most common first move.',
      marks: [ring('e4', 'green', 'w')],
    },
    {
      moves: [],
      say: 'Your turn. Do not copy with e5. Play the move that gives the Sicilian its name: a pawn from the side that fights for d4.',
      ask: {
        answers: [{ san: 'c5', say: '1...c5. The pawn takes control of d4, the square White would like most, and it keeps the e-pawn at home.' }],
        nudge: 'It is the pawn on the queenside, next to the d-pawn: c7 to c5.',
        marks: [green('c5', 'd4', 'b')],
      },
    },
    {
      moves: ['Nf3'],
      say: 'White plays 2.Nf3, getting ready for d4. White would like to open the centre and use the lead in development.',
      marks: [green('f3', 'd4', 'w')],
    },
    {
      moves: [],
      say: 'Your turn. Control e5 and open the bishop on c8 with one move.',
      ask: {
        answers: [
          { san: 'd6', say: '2...d6. It controls e5, so White cannot push e5, and it opens the c8 bishop. The price: you give up ...d5 for now.' },
          { san: 'Nc6', alt: true, say: '2...Nc6 is a main move as well, and a fine choice. Today I will play 2...d6, the Najdorf way.' },
          { san: 'e6', alt: true, say: '2...e6 is also good, but it closes in the bishop on c8. Today I will play 2...d6.' },
        ],
        nudge: 'The pawn right next to the c-pawn takes one step: d7 to d6.',
        marks: [green('d6', 'e5', 'b'), green('c8', 'g4', 'b')],
      },
    },
    {
      moves: ['d4'],
      say: 'White opens the centre with 3.d4. The pawn on d4 attacks your c-pawn, which is exactly the trade you wanted.',
      marks: [red('d4', 'c5', 'w'), green('c5', 'd4', 'b')],
    },
    {
      moves: [],
      say: 'Your turn. Take the pawn. This is the trade the Sicilian is about.',
      ask: {
        answers: [{ san: 'cxd4', say: '3...cxd4. You trade a wing pawn for a centre pawn. White has no d-pawn left, and you have the half-open c-file for your queen and rooks, for instance ...Qc7.' }],
        nudge: 'The c-pawn captures the white pawn on d4.',
        marks: [green('d8', 'c7', 'b')],
      },
    },
    {
      moves: ['Nxd4'],
      say: 'White recaptures with the knight. Now White has e4 only, while you have two central pawns, e7 and d6, and a free c-file. Black is fine.',
      marks: [ring('d4', 'green', 'w')],
    },
    {
      moves: [],
      say: 'Your turn. Develop the knight so it attacks the pawn on e4.',
      ask: {
        answers: [{ san: 'Nf6', say: '4...Nf6 attacks e4 and develops a piece.' }],
        nudge: 'The knight on g8 goes to f6, where it attacks the pawn on e4.',
        marks: [green('f6', 'e4', 'b')],
      },
    },
    {
      moves: ['Nc3'],
      say: 'White defends the pawn with 5.Nc3. White is ahead in development, so you will need a plan.',
      marks: [green('c3', 'e4', 'w')],
    },
    {
      moves: [],
      say: 'Your turn. A quiet move with a big idea. It takes the square b5 away from White\'s pieces and prepares ...b5.',
      ask: {
        answers: [
          { san: 'a6', say: '5...a6, the Najdorf. It looks slow, but it stops a knight or bishop from landing on b5 and prepares queenside play with ...b5.' },
          { san: 'e6', alt: true, say: '5...e6 is also a good move (the Scheveningen). Today we play the Najdorf with 5...a6.' },
          { san: 'Nc6', alt: true, say: '5...Nc6 is a fine move, too. Today we play 5...a6.' },
        ],
        nudge: 'The pawn at the edge of the board can take b5 under control: a7 to a6.',
        marks: [green('a6', 'b5', 'b')],
      },
    },
    {
      moves: ['Be3'],
      say: 'White plays 6.Be3, the start of the English Attack. White plans f3, Qd2 and castling on the queenside, then pushes the g-pawn at your king.',
      marks: [green('e3', 'h6', 'w')],
    },
    {
      moves: [],
      say: 'Your turn. Chase the knight from its fine square in the centre.',
      ask: {
        answers: [
          { san: 'e5', say: '6...e5. The pawn attacks the knight and takes space. The bad side: the square d5 is now a hole you must keep an eye on.' },
          { san: 'e6', alt: true, say: '6...e6 is the more solid option, and also main-line. Today I will play 6...e5.' },
        ],
        nudge: 'Push the e-pawn two squares so that it attacks the knight on d4.',
        marks: [green('e5', 'd4', 'b')],
      },
    },
    {
      moves: ['Nb3', 'Be6'],
      say: 'The knight retreats to b3, and you develop the bishop with 7...Be6. It is free now that the d-pawn has moved, and it hits the knight on b3.',
      marks: [green('e6', 'b3', 'b')],
    },
    {
      moves: ['f3', 'Be7', 'Qd2', 'O-O', 'O-O-O'],
      say: 'White protects e4 with f3 and brings the queen out. You play ...Be7 and castle. Both kings are ready. White will attack on the kingside with g4 and h4, and you will counterattack on the queenside with ...b5 and ...Rc8. This is the heart of the Najdorf.',
      marks: [ring('c8', 'green', 'b')],
    },
  ],
};
