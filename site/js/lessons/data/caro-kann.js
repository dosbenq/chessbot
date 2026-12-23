// Lesson 6: the Caro-Kann Defense (Classical), as Black (#290).
// 1.e4 c6 2.d4 d5 3.Nc3 dxe4 4.Nxe4 Bf5 5.Ng3 Bg6 6.h4 h6 7.Nf3 Nd7 8.h5 Bh7 9.Bd3 Bxd3 10.Qxd3 e6 11.Bf4 Ngf6 12.O-O-O Be7.
import { green, red, amber, ring } from '../marks.js';

export default {
  id: 'caro-kann',
  title: 'Caro-Kann Defense',
  side: 'black',
  minutes: 7,
  blurb: 'A rock-solid defence for Black. Get the light-squared bishop out before you close the position.',
  openingId: 'black-caro-kann-defense',
  steps: [
    {
      moves: [],
      say: 'Another lesson as Black: the Caro-Kann. It is solid and clear. The big idea is simple: Black prepares ...d5, and brings the bishop from c8 out before it can be shut in.',
    },
    {
      moves: ['e4'],
      say: 'White begins with 1.e4.',
      marks: [ring('e4', 'green', 'w')],
    },
    {
      moves: [],
      say: 'Your turn. Prepare a central pawn move with a quiet pawn move of your own.',
      ask: {
        answers: [{ san: 'c6', say: '1...c6. The pawn supports ...d5. The good side: d5 will be well protected. The bad side: the knight on b8 loses the c6 square and will go to d7.' }],
        nudge: 'The pawn on the c-file takes one step. It will support a pawn on d5.',
        marks: [green('c6', 'd5', 'b')],
      },
    },
    {
      moves: ['d4'],
      say: 'White takes the centre with 2.d4.',
      marks: [ring('d4', 'green', 'w')],
    },
    {
      moves: [],
      say: 'Your turn. Now strike at the centre.',
      ask: {
        answers: [{ san: 'd5', say: '2...d5. The pawn attacks e4, and it is protected by the c6 pawn.' }],
        nudge: 'Push the pawn in front of the queen two squares, to d5.',
        marks: [green('d5', 'e4', 'b')],
      },
    },
    {
      moves: [],
      say: 'White has three main tries. 3.Nc3 defends the pawn, and is the classical move. 3.e5, the Advance, grabs space: you answer with ...Bf5 too. 3.exd5 cxd5 is the Exchange, a quiet line. Use the buttons below to see the two side lines on the board, then come back to the lesson.',
      marks: [green('b1', 'c3', 'w'), amber('e4', 'e5', 'w'), amber('e4', 'd5', 'w')],
      previews: [
        {
          label: 'See 3.e5',
          moves: ['e5', 'Bf5'],
          say: 'This is 3.e5, the Advance. White gains space, but the c8 bishop is still free, so you take it out with 3...Bf5 before playing ...e6. The green ring shows where it goes.',
          marks: [ring('f5', 'green', 'b'), ring('e5', 'amber', 'w')],
        },
        {
          label: 'See 3.exd5',
          moves: ['exd5', 'cxd5'],
          say: 'This is 3.exd5 cxd5, the Exchange. The pawns are even, the centre is symmetrical and the game is quiet. The c8 bishop still has its diagonal, so there is no problem for you.',
          marks: [green('c8', 'f5', 'b'), ring('d5', 'green', 'b')],
        },
      ],
    },
    {
      moves: ['Nc3'],
      say: 'White plays the main move, 3.Nc3. Your turn: take the pawn.',
      ask: {
        answers: [{ san: 'dxe4', say: '3...dxe4. You take the pawn and open the diagonal of the bishop on c8.' }],
        nudge: 'The pawn on d5 captures the pawn on e4.',
        marks: [green('c8', 'f5', 'b')],
      },
    },
    {
      moves: ['Nxe4'],
      say: 'White takes back, 4.Nxe4. Now comes the key moment of the Caro-Kann. Which bishop should come out, and before which pawn move?',
      ask: {
        answers: [{ san: 'Bf5', say: '4...Bf5! The good bishop gets out before ...e6 closes the door, and it attacks the knight on e4.' }],
        nudge: 'The bishop on c8 has an open diagonal now. Go out to f5.',
        nudges: { e6: 'That is the trap! After ...e6 the bishop on c8 is locked in behind its own pawn. Bring the bishop out first.' },
        marks: [green('f5', 'e4', 'b')],
      },
    },
    {
      moves: ['Ng3'],
      say: 'White attacks the bishop with 5.Ng3. Your turn. Keep it on the diagonal.',
      ask: {
        answers: [{ san: 'Bg6', say: '5...Bg6. The bishop stays active, and it still looks at the white pawn on c2.' }],
        nudge: 'The bishop on f5 is attacked by the knight. Retreat it one square along its diagonal.',
        marks: [green('g6', 'c2', 'b')],
      },
    },
    {
      moves: ['h4'],
      say: 'White plays 6.h4, threatening h5 to chase the bishop off its diagonal. Your turn. Give the bishop some air.',
      ask: {
        answers: [{ san: 'h6', say: '6...h6. If White plays h5, the bishop has a square to go to: h7.' }],
        nudge: 'Move the pawn in front of the king by one square so that the bishop gets the h7 square.',
        marks: [green('g6', 'h7', 'b'), red('h4', 'h5', 'w')],
      },
    },
    {
      moves: ['Nf3', 'Nd7'],
      say: 'White develops with 7.Nf3, and Black develops the b8 knight to d7, since c6 is taken. The knight on d7 covers e5 and f6. Next the g8 knight comes to f6, so that if White trades there, Black retakes with a knight.',
      marks: [green('d7', 'e5', 'b')],
    },
    {
      moves: ['h5'],
      say: 'White plays 8.h5. Your turn. The bishop is attacked.',
      ask: {
        answers: [{ san: 'Bh7', say: '8...Bh7. Thanks to 6...h6 the bishop has a safe square, and it still looks along the diagonal towards c2 and b1, where the white king often goes after long castling.' }],
        nudge: 'The pawn on h5 attacks the bishop. Go to the square next to the edge: h7.',
        marks: [green('h7', 'c2', 'b')],
      },
    },
    {
      moves: ['Bd3'],
      say: 'White offers a trade with 9.Bd3. Your turn. Trading your good bishop for White\'s best one is fine for you.',
      ask: {
        answers: [{ san: 'Bxd3', say: '9...Bxd3. You trade off White\'s most dangerous bishop and the exchange costs you nothing.' }],
        nudge: 'Your bishop on h7 can take the white bishop on d3.',
        marks: [ring('d3', 'green', 'b')],
      },
    },
    {
      moves: ['Qxd3'],
      say: 'White retakes with the queen. Now your bishop is gone from c8, so ...e6 no longer locks anything in. Close the position safely.',
      ask: {
        answers: [{ san: 'e6', say: '10...e6. Now it is safe. The pawn supports d5 and prepares to develop the kingside.' }],
        nudge: 'The pawn in front of the king steps forward one square, to e6.',
        marks: [green('e6', 'd5', 'b')],
      },
    },
    {
      moves: ['Bf4', 'Ngf6', 'O-O-O', 'Be7'],
      say: 'White develops with Bf4, and you answer with ...Ngf6 and ...Be7. White castles on the long side. The position is solid and level: Black has no weaknesses, and the plan is to castle, play ...c5 and fight in the centre. White can also play Bd2 on move 11, the other main line. That is the Caro-Kann!',
      marks: [ring('e7', 'green', 'b')],
    },
  ],
};
