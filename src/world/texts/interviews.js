'use strict';
// Questions d'interview sans IA (2.0, round C), par thème. Le thème suit l'émission (podcast = vie perso et carrière,
// plateau télé = football, magazine = style de vie, chaîne du club = le club, documentaire = carrière, live caritatif =
// la cause). {C} club, {O} émission. Il répond par un ton (ouvert, prudent, audacieux, collectif) : pas de texte libre.
// Ajouter une question = une entrée { fr, en, pt, es, it, de } dans le bon thème ; pickFresh évite les répétitions.

const INTERVIEW_QUESTIONS = {
  personal: [
    { fr: 'Qui est la personne qui t’a le plus aidé à arriver là où tu es ?', en: 'Who helped you the most to get where you are?', pt: 'Quem mais te ajudou a chegar onde você está?', es: '¿Quién te ayudó más a llegar hasta aquí?', it: 'Chi ti ha aiutato di più ad arrivare fin qui?', de: 'Wer hat dir am meisten geholfen, so weit zu kommen?' },
    { fr: 'À quoi ressemble une journée off pour toi, loin du football ?', en: 'What does a day off look like for you, away from football?', pt: 'Como é um dia de folga para você, longe do futebol?', es: '¿Cómo es un día libre para ti, lejos del fútbol?', it: 'Com’è una giornata libera per te, lontano dal calcio?', de: 'Wie sieht ein freier Tag für dich aus, weit weg vom Fußball?' },
    { fr: 'Qu’est-ce que les gens ne savent pas sur toi ?', en: 'What don’t people know about you?', pt: 'O que as pessoas não sabem sobre você?', es: '¿Qué es lo que la gente no sabe de ti?', it: 'Che cosa la gente non sa di te?', de: 'Was wissen die Leute nicht über dich?' },
    { fr: 'Comment ta famille vit-elle ta carrière ?', en: 'How does your family live through your career?', pt: 'Como sua família vive a sua carreira?', es: '¿Cómo vive tu familia tu carrera?', it: 'Come vive la tua famiglia la tua carriera?', de: 'Wie erlebt deine Familie deine Karriere?' },
    { fr: 'Quelle musique écoutes-tu avant un match ?', en: 'What music do you listen to before a game?', pt: 'Que música você ouve antes de um jogo?', es: '¿Qué música escuchas antes de un partido?', it: 'Che musica ascolti prima di una partita?', de: 'Welche Musik hörst du vor einem Spiel?' },
    { fr: 'Ton premier souvenir avec un ballon ?', en: 'Your first memory with a football?', pt: 'Sua primeira lembrança com uma bola?', es: '¿Tu primer recuerdo con un balón?', it: 'Il tuo primo ricordo con un pallone?', de: 'Deine erste Erinnerung an einen Fußball?' },
    { fr: 'Est-ce que la pression te fait parfois douter ?', en: 'Does the pressure ever make you doubt yourself?', pt: 'A pressão às vezes te faz duvidar?', es: '¿La presión te hace dudar a veces?', it: 'La pressione a volte ti fa dubitare?', de: 'Lässt dich der Druck manchmal zweifeln?' },
  ],
  football: [
    { fr: 'Comment analyses-tu la saison de {C} jusqu’ici ?', en: 'How do you rate {C}’s season so far?', pt: 'Como você avalia a temporada do {C} até agora?', es: '¿Cómo valoras la temporada del {C} hasta ahora?', it: 'Come giudichi la stagione del {C} finora?', de: 'Wie bewertest du die Saison von {C} bisher?' },
    { fr: 'Quel adversaire t’a posé le plus de problèmes cette saison ?', en: 'Which opponent has given you the most trouble this season?', pt: 'Qual adversário te deu mais trabalho nesta temporada?', es: '¿Qué rival te ha dado más problemas esta temporada?', it: 'Quale avversario ti ha creato più problemi in questa stagione?', de: 'Welcher Gegner hat dir in dieser Saison die meisten Probleme bereitet?' },
    { fr: 'Le système du coach te convient-il ?', en: 'Does the coach’s system suit you?', pt: 'O esquema do treinador combina com você?', es: '¿Te va bien el sistema del entrenador?', it: 'Il modulo dell’allenatore ti si addice?', de: 'Passt dir das System des Trainers?' },
    { fr: 'Quel est l’objectif réaliste pour {C} cette saison ?', en: 'What’s a realistic target for {C} this season?', pt: 'Qual é o objetivo realista do {C} nesta temporada?', es: '¿Cuál es el objetivo realista del {C} esta temporada?', it: 'Qual è l’obiettivo realistico del {C} in questa stagione?', de: 'Was ist ein realistisches Ziel für {C} in dieser Saison?' },
    { fr: 'Sur quoi travailles-tu le plus à l’entraînement en ce moment ?', en: 'What are you working on most in training right now?', pt: 'No que você mais está trabalhando nos treinos agora?', es: '¿En qué estás trabajando más en los entrenamientos ahora?', it: 'Su cosa stai lavorando di più in allenamento adesso?', de: 'Woran arbeitest du im Training gerade am meisten?' },
    { fr: 'Le match que tu revois le plus souvent dans ta tête ?', en: 'The game you replay most often in your head?', pt: 'O jogo que você mais revê na cabeça?', es: '¿El partido que más repasas en tu cabeza?', it: 'La partita che rivedi più spesso nella tua testa?', de: 'Das Spiel, das du am häufigsten im Kopf durchgehst?' },
    { fr: 'Quel joueur de l’équipe est le plus sous-estimé ?', en: 'Who’s the most underrated player in the squad?', pt: 'Qual jogador do elenco é o mais subestimado?', es: '¿Qué jugador de la plantilla está más infravalorado?', it: 'Qual è il giocatore più sottovalutato della rosa?', de: 'Wer ist der unterschätzteste Spieler im Kader?' },
  ],
  lifestyle: [
    { fr: 'Ton style, c’est plutôt discret ou tu aimes te faire remarquer ?', en: 'Is your style low-key, or do you like to stand out?', pt: 'Seu estilo é discreto ou você gosta de chamar atenção?', es: '¿Tu estilo es discreto o te gusta llamar la atención?', it: 'Il tuo stile è sobrio o ti piace farti notare?', de: 'Ist dein Stil eher dezent, oder fällst du gern auf?' },
    { fr: 'Le plus bel achat que tu t’es offert depuis que tu es pro ?', en: 'The best thing you’ve bought yourself since turning pro?', pt: 'A melhor compra que você fez desde que virou profissional?', es: '¿Lo mejor que te has comprado desde que eres profesional?', it: 'L’acquisto più bello che ti sei fatto da professionista?', de: 'Das Schönste, was du dir als Profi gekauft hast?' },
    { fr: 'Comment gères-tu les réseaux sociaux et les critiques ?', en: 'How do you handle social media and the criticism?', pt: 'Como você lida com as redes sociais e as críticas?', es: '¿Cómo llevas las redes sociales y las críticas?', it: 'Come gestisci i social e le critiche?', de: 'Wie gehst du mit Social Media und Kritik um?' },
    { fr: 'Une ville où tu rêves de vivre après ta carrière ?', en: 'A city you dream of living in after your career?', pt: 'Uma cidade onde você sonha morar depois da carreira?', es: '¿Una ciudad donde sueñas vivir después de tu carrera?', it: 'Una città dove sogni di vivere dopo la carriera?', de: 'Eine Stadt, in der du nach deiner Karriere leben möchtest?' },
    { fr: 'Ton plat préféré, et celui que tu t’interdis ?', en: 'Your favourite dish, and the one you won’t let yourself have?', pt: 'Seu prato favorito, e aquele que você se proíbe?', es: '¿Tu plato favorito, y el que te prohíbes?', it: 'Il tuo piatto preferito, e quello che ti vieti?', de: 'Dein Lieblingsessen, und das, das du dir verbietest?' },
    { fr: 'L’argent a-t-il changé ta façon de vivre ?', en: 'Has money changed the way you live?', pt: 'O dinheiro mudou seu jeito de viver?', es: '¿El dinero ha cambiado tu forma de vivir?', it: 'I soldi hanno cambiato il tuo modo di vivere?', de: 'Hat Geld deine Art zu leben verändert?' },
  ],
  club: [
    { fr: 'Que représente {C} pour toi ?', en: 'What does {C} mean to you?', pt: 'O que o {C} representa para você?', es: '¿Qué significa el {C} para ti?', it: 'Che cosa rappresenta il {C} per te?', de: 'Was bedeutet dir {C}?' },
    { fr: 'Un message pour les supporters qui vous suivent partout ?', en: 'A message for the fans who follow you everywhere?', pt: 'Uma mensagem para a torcida que acompanha vocês em todo lugar?', es: '¿Un mensaje para la afición que os sigue a todas partes?', it: 'Un messaggio per i tifosi che vi seguono ovunque?', de: 'Eine Botschaft an die Fans, die euch überallhin folgen?' },
    { fr: 'Qui est le plus drôle du vestiaire ?', en: 'Who’s the funniest in the dressing room?', pt: 'Quem é o mais engraçado do vestiário?', es: '¿Quién es el más gracioso del vestuario?', it: 'Chi è il più simpatico dello spogliatoio?', de: 'Wer ist der Lustigste in der Kabine?' },
    { fr: 'Ton moment préféré sous ce maillot ?', en: 'Your favourite moment in this shirt?', pt: 'Seu momento favorito com esta camisa?', es: '¿Tu momento favorito con esta camiseta?', it: 'Il tuo momento preferito con questa maglia?', de: 'Dein schönster Moment in diesem Trikot?' },
    { fr: 'Comment se passe la vie au centre d’entraînement ?', en: 'What’s life like at the training ground?', pt: 'Como é a vida no centro de treinamento?', es: '¿Cómo es la vida en la ciudad deportiva?', it: 'Com’è la vita al centro sportivo?', de: 'Wie ist das Leben am Trainingsgelände?' },
    { fr: 'Les jeunes de l’académie te demandent souvent des conseils ?', en: 'Do the academy kids often ask you for advice?', pt: 'Os garotos da base costumam te pedir conselhos?', es: '¿Los chicos de la cantera te piden consejos a menudo?', it: 'I ragazzi del vivaio ti chiedono spesso consigli?', de: 'Fragen dich die Jugendspieler oft um Rat?' },
  ],
  career: [
    { fr: 'Le moment où tu as su que tu deviendrais professionnel ?', en: 'The moment you knew you’d become a professional?', pt: 'O momento em que você soube que seria profissional?', es: '¿El momento en que supiste que serías profesional?', it: 'Il momento in cui hai capito che saresti diventato professionista?', de: 'Der Moment, in dem du wusstest, dass du Profi wirst?' },
    { fr: 'Le choix de carrière le plus difficile que tu aies fait ?', en: 'The hardest career decision you’ve made?', pt: 'A decisão mais difícil da sua carreira?', es: '¿La decisión más difícil de tu carrera?', it: 'La scelta più difficile della tua carriera?', de: 'Die schwerste Entscheidung deiner Karriere?' },
    { fr: 'Où te vois-tu dans cinq ans ?', en: 'Where do you see yourself in five years?', pt: 'Onde você se vê daqui a cinco anos?', es: '¿Dónde te ves dentro de cinco años?', it: 'Dove ti vedi tra cinque anni?', de: 'Wo siehst du dich in fünf Jahren?' },
    { fr: 'Un échec qui t’a fait grandir ?', en: 'A setback that made you grow?', pt: 'Um fracasso que te fez crescer?', es: '¿Un fracaso que te hizo crecer?', it: 'Un fallimento che ti ha fatto crescere?', de: 'Ein Rückschlag, an dem du gewachsen bist?' },
    { fr: 'Le coach qui t’a le plus marqué ?', en: 'The coach who left the biggest mark on you?', pt: 'O treinador que mais te marcou?', es: '¿El entrenador que más te marcó?', it: 'L’allenatore che ti ha segnato di più?', de: 'Der Trainer, der dich am meisten geprägt hat?' },
    { fr: 'Quel héritage aimerais-tu laisser ?', en: 'What legacy would you like to leave?', pt: 'Que legado você gostaria de deixar?', es: '¿Qué legado te gustaría dejar?', it: 'Che eredità vorresti lasciare?', de: 'Welches Vermächtnis möchtest du hinterlassen?' },
  ],
  cause: [
    { fr: 'Pourquoi cette cause compte-t-elle pour toi ?', en: 'Why does this cause matter to you?', pt: 'Por que essa causa é importante para você?', es: '¿Por qué te importa esta causa?', it: 'Perché questa causa è importante per te?', de: 'Warum ist dir dieses Anliegen wichtig?' },
    { fr: 'Les footballeurs en font-ils assez pour leur communauté ?', en: 'Do footballers do enough for their community?', pt: 'Os jogadores fazem o bastante pela comunidade?', es: '¿Hacen los futbolistas lo suficiente por su comunidad?', it: 'I calciatori fanno abbastanza per la loro comunità?', de: 'Tun Fußballer genug für ihre Gemeinschaft?' },
    { fr: 'Un enfant que tu as rencontré et qui t’a marqué ?', en: 'A child you met who stayed with you?', pt: 'Uma criança que você conheceu e que te marcou?', es: '¿Un niño que conociste y que te marcó?', it: 'Un bambino che hai conosciuto e che ti è rimasto dentro?', de: 'Ein Kind, das du getroffen hast und nicht vergisst?' },
    { fr: 'Que dirais-tu à ceux qui hésitent à donner ?', en: 'What would you say to people unsure about giving?', pt: 'O que você diria a quem hesita em doar?', es: '¿Qué dirías a quien duda en donar?', it: 'Cosa diresti a chi esita a donare?', de: 'Was sagst du Leuten, die beim Spenden zögern?' },
    { fr: 'Ton premier geste solidaire, tu t’en souviens ?', en: 'Do you remember the first time you gave back?', pt: 'Você se lembra do seu primeiro gesto solidário?', es: '¿Recuerdas tu primer gesto solidario?', it: 'Ti ricordi il tuo primo gesto di solidarietà?', de: 'Erinnerst du dich an deine erste gute Tat?' },
  ],
  general: [
    { fr: 'Merci d’être avec nous sur {O}. Comment te sens-tu en ce moment ?', en: 'Thanks for joining us on {O}. How are you feeling right now?', pt: 'Obrigado por estar no {O}. Como você está se sentindo agora?', es: 'Gracias por estar en {O}. ¿Cómo te sientes ahora mismo?', it: 'Grazie di essere con noi a {O}. Come ti senti in questo momento?', de: 'Danke, dass du bei {O} bist. Wie fühlst du dich gerade?' },
    { fr: 'Un conseil à ton toi de quinze ans ?', en: 'One piece of advice for your fifteen-year-old self?', pt: 'Um conselho para você aos quinze anos?', es: '¿Un consejo para ti con quince años?', it: 'Un consiglio al te stesso di quindici anni?', de: 'Ein Rat an dein fünfzehnjähriges Ich?' },
    { fr: 'Le joueur que tu admirais enfant ?', en: 'The player you looked up to as a kid?', pt: 'O jogador que você admirava quando criança?', es: '¿El jugador al que admirabas de niño?', it: 'Il giocatore che ammiravi da bambino?', de: 'Zu welchem Spieler hast du als Kind aufgeschaut?' },
    { fr: 'Qu’est-ce qui te fait le plus rire en ce moment ?', en: 'What makes you laugh the most these days?', pt: 'O que mais te faz rir ultimamente?', es: '¿Qué es lo que más te hace reír últimamente?', it: 'Cosa ti fa ridere di più in questo periodo?', de: 'Was bringt dich zurzeit am meisten zum Lachen?' },
    { fr: 'Une habitude que tu ne lâcherais pour rien au monde ?', en: 'A habit you’d never give up?', pt: 'Um hábito que você não largaria por nada?', es: '¿Un hábito que no dejarías por nada?', it: 'Un’abitudine a cui non rinunceresti per niente al mondo?', de: 'Eine Gewohnheit, die du nie aufgeben würdest?' },
    { fr: 'Si tu n’étais pas footballeur, tu serais… ?', en: 'If you weren’t a footballer, you’d be…?', pt: 'Se você não fosse jogador, seria…?', es: 'Si no fueras futbolista, serías…?', it: 'Se non fossi un calciatore, saresti…?', de: 'Wenn du kein Fußballer wärst, wärst du…?' },
    { fr: 'Le compliment qui t’a le plus touché ?', en: 'The compliment that meant the most to you?', pt: 'O elogio que mais te tocou?', es: '¿El elogio que más te llegó?', it: 'Il complimento che ti ha toccato di più?', de: 'Das Kompliment, das dir am meisten bedeutet hat?' },
    { fr: 'Pour finir : un mot pour ceux qui nous regardent ?', en: 'To finish: a word for everyone watching?', pt: 'Para terminar: uma palavra para quem está nos vendo?', es: 'Para terminar: ¿unas palabras para quienes nos ven?', it: 'Per chiudere: una parola per chi ci guarda?', de: 'Zum Schluss: ein Wort an alle, die zuschauen?' },
  ],
};

// Les thèmes de chaque genre d'émission (le premier compte double).
const INTERVIEW_THEMES = {
  podcast: ['personal', 'career', 'general'],
  tv_show: ['football', 'general'],
  magazine_cover: ['lifestyle', 'personal'],
  club_channel: ['club', 'football'],
  documentary: ['career', 'personal'],
  charity_stream: ['cause', 'personal'],
};

// 2026-11-28 : beaucoup plus de questions (owner : « on ne peut pas tourner sur quelques questions »), inspirées des vraies
// interviews de joueurs ; ajoutées aux thèmes ci-dessus.
const Q = (fr, en, pt, es, it, de) => ({ fr, en, pt, es, it, de });
const INTERVIEW_MORE = {
  personal: [
    Q('Qu’as-tu dû sacrifier, adolescent, pour devenir pro ?', 'What did you have to give up as a teenager to turn professional?', 'Do que você teve que abrir mão na adolescência para virar profissional?', '¿A qué tuviste que renunciar de adolescente para ser profesional?', 'A cosa hai dovuto rinunciare da ragazzo per diventare professionista?', 'Worauf musstest du als Teenager verzichten, um Profi zu werden?'),
    Q('Tu te souviens de ton premier jour loin de chez toi pour le football ?', 'Do you remember your first day away from home for football?', 'Você lembra do seu primeiro dia longe de casa por causa do futebol?', '¿Recuerdas tu primer día lejos de casa por el fútbol?', 'Ti ricordi il tuo primo giorno lontano da casa per il calcio?', 'Erinnerst du dich an deinen ersten Tag fern von zu Hause wegen des Fußballs?'),
    Q('Quel conseil donnerais-tu au gamin de quinze ans que tu étais ?', 'What advice would you give to your fifteen-year-old self?', 'Que conselho você daria para o garoto de quinze anos que você foi?', '¿Qué consejo le darías al chaval de quince años que fuiste?', 'Che consiglio daresti al ragazzino di quindici anni che eri?', 'Welchen Rat würdest du deinem fünfzehnjährigen Ich geben?'),
    Q('Qui te dit la vérité quand tu joues mal ?', 'Who tells you the truth when you play badly?', 'Quem te fala a verdade quando você joga mal?', '¿Quién te dice la verdad cuando juegas mal?', 'Chi ti dice la verità quando giochi male?', 'Wer sagt dir die Wahrheit, wenn du schlecht spielst?'),
    Q('Ton premier gros achat avec ton premier contrat ?', 'The first big thing you bought with your first contract?', 'A primeira coisa grande que você comprou com o primeiro contrato?', '¿Lo primero grande que compraste con tu primer contrato?', 'La prima cosa importante che hai comprato con il primo contratto?', 'Das erste Große, das du dir vom ersten Vertrag gekauft hast?'),
    Q('Qui appelles-tu en premier après un match ?', 'Who is the first person you call after a match?', 'Quem é a primeira pessoa para quem você liga depois de um jogo?', '¿A quién llamas primero después de un partido?', 'Chi è la prima persona che chiami dopo una partita?', 'Wen rufst du nach einem Spiel als Erstes an?'),
  ],
  football: [
    Q('Le défenseur le plus dur que tu aies affronté ?', 'The toughest defender you have ever faced?', 'O zagueiro mais duro que você já enfrentou?', '¿El defensa más duro al que te has enfrentado?', 'Il difensore più duro che tu abbia mai affrontato?', 'Der härteste Verteidiger, gegen den du je gespielt hast?'),
    Q('Tu revois tes matchs ? Qu’est-ce que tu cherches ?', 'Do you watch your matches back? What do you look for?', 'Você revê seus jogos? O que você procura?', '¿Vuelves a ver tus partidos? ¿Qué buscas?', 'Riguardi le tue partite? Cosa cerchi?', 'Schaust du dir deine Spiele noch einmal an? Worauf achtest du?'),
    Q('Ce que tu travailles à l’entraînement et que personne ne voit ?', 'What do you work on in training that nobody sees?', 'O que você treina que ninguém vê?', '¿Qué trabajas en los entrenamientos que nadie ve?', 'Su cosa lavori in allenamento che nessuno vede?', 'Woran arbeitest du im Training, was niemand sieht?'),
    Q('Si tu pouvais choisir ton poste, ce serait lequel ?', 'If you could choose your position, which would it be?', 'Se pudesse escolher sua posição, qual seria?', 'Si pudieras elegir tu posición, ¿cuál sería?', 'Se potessi scegliere il tuo ruolo, quale sarebbe?', 'Wenn du deine Position wählen könntest, welche wäre es?'),
    Q('Le stade où l’ambiance t’a le plus marqué ?', 'The stadium whose atmosphere struck you the most?', 'O estádio com o clima que mais te marcou?', '¿El estadio cuyo ambiente más te ha impresionado?', 'Lo stadio la cui atmosfera ti ha colpito di più?', 'Das Stadion, dessen Stimmung dich am meisten beeindruckt hat?'),
    Q('Un rituel d’avant-match que tu n’as jamais raconté ?', 'A pre-match ritual you have never told anyone about?', 'Um ritual pré-jogo que você nunca contou a ninguém?', '¿Un ritual previo al partido que nunca has contado?', 'Un rito pre-partita che non hai mai raccontato?', 'Ein Ritual vor dem Spiel, von dem du noch nie erzählt hast?'),
    Q('Le but que les gens te rappellent tout le temps ?', 'The goal people keep reminding you of?', 'O gol que as pessoas sempre te lembram?', '¿El gol que la gente siempre te recuerda?', 'Il gol che la gente ti ricorda sempre?', 'Das Tor, an das dich die Leute ständig erinnern?'),
  ],
  lifestyle: [
    Q('Ce qu’il y a dans ta playlist en ce moment ?', 'What is on your playlist right now?', 'O que está na sua playlist agora?', '¿Qué tienes ahora en tu lista de canciones?', 'Cosa c’è nella tua playlist in questo momento?', 'Was läuft gerade in deiner Playlist?'),
    Q('Le plat de chez toi qui te manque le plus ?', 'The dish from home you miss the most?', 'O prato de casa que você mais sente falta?', '¿El plato de casa que más echas de menos?', 'Il piatto di casa che ti manca di più?', 'Das Gericht von zu Hause, das du am meisten vermisst?'),
    Q('Tu joues aux jeux vidéo ? Tu te prends toi-même ?', 'Do you play video games? Do you pick yourself?', 'Você joga videogame? Escolhe você mesmo?', '¿Juegas a videojuegos? ¿Te eliges a ti mismo?', 'Giochi ai videogiochi? Scegli te stesso?', 'Spielst du Videospiele? Nimmst du dich selbst?'),
    Q('Un sport ou un athlète, hors football, que tu admires ?', 'A sport or an athlete outside football that you admire?', 'Um esporte ou atleta, fora do futebol, que você admira?', '¿Un deporte o un deportista, fuera del fútbol, que admires?', 'Uno sport o un atleta, fuori dal calcio, che ammiri?', 'Eine Sportart oder ein Sportler außerhalb des Fußballs, die du bewunderst?'),
    Q('Comment la célébrité a changé ton quotidien ?', 'How has fame changed your everyday life?', 'Como a fama mudou o seu dia a dia?', '¿Cómo ha cambiado la fama tu día a día?', 'Come la fama ha cambiato la tua quotidianità?', 'Wie hat der Ruhm deinen Alltag verändert?'),
    Q('Ce sur quoi tu ne dépenserais jamais d’argent ?', 'What would you never spend money on?', 'Em que você nunca gastaria dinheiro?', '¿En qué no gastarías nunca dinero?', 'Per cosa non spenderesti mai soldi?', 'Wofür würdest du nie Geld ausgeben?'),
  ],
  club: [
    Q('Qui est le blagueur du vestiaire de {C} ?', 'Who is the joker in the {C} dressing room?', 'Quem é o piadista do vestiário do {C}?', '¿Quién es el bromista del vestuario del {C}?', 'Chi è il burlone dello spogliatoio del {C}?', 'Wer ist der Spaßvogel in der Kabine von {C}?'),
    Q('Le chant des supporters qui te donne des frissons ?', 'The fans’ chant that gives you goosebumps?', 'O canto da torcida que te arrepia?', '¿El cántico de la afición que te pone la piel de gallina?', 'Il coro dei tifosi che ti fa venire i brividi?', 'Der Fangesang, bei dem du Gänsehaut bekommst?'),
    Q('Qui met la musique dans le vestiaire, et c’est bien ?', 'Who plays the music in the dressing room, and is it any good?', 'Quem coloca a música no vestiário, e é boa?', '¿Quién pone la música en el vestuario, y es buena?', 'Chi mette la musica nello spogliatoio, ed è bella?', 'Wer macht in der Kabine die Musik, und ist sie gut?'),
    Q('Ton coéquipier le plus proche en dehors du terrain ?', 'Your closest team-mate off the pitch?', 'Seu companheiro mais próximo fora de campo?', '¿Tu compañero más cercano fuera del campo?', 'Il compagno a cui sei più legato fuori dal campo?', 'Dein engster Mitspieler abseits des Platzes?'),
    Q('Un supporter de {C} que tu n’oublieras jamais ?', 'A {C} supporter you will never forget?', 'Um torcedor do {C} que você nunca vai esquecer?', '¿Un aficionado del {C} que nunca olvidarás?', 'Un tifoso del {C} che non dimenticherai mai?', 'Ein Fan von {C}, den du nie vergessen wirst?'),
  ],
  career: [
    Q('Le trophée que tu rêves de soulever plus que tout ?', 'The trophy you dream of lifting more than any other?', 'O troféu que você mais sonha em levantar?', '¿El trofeo que más sueñas con levantar?', 'Il trofeo che sogni di alzare più di ogni altro?', 'Die Trophäe, von der du am meisten träumst?'),
    Q('À quelle légende te compare-t-on, et c’est juste ?', 'Which legend do people compare you to, and is it fair?', 'Com qual lenda te comparam, e é justo?', '¿Con qué leyenda te comparan, y es justo?', 'A quale leggenda ti paragonano, ed è giusto?', 'Mit welcher Legende vergleicht man dich, und ist das fair?'),
    Q('Tu penses déjà à l’après-carrière ?', 'Do you already think about life after football?', 'Você já pensa na vida depois do futebol?', '¿Ya piensas en la vida después del fútbol?', 'Pensi già alla vita dopo il calcio?', 'Denkst du schon an das Leben nach dem Fußball?'),
    Q('Le moment le plus dur de ta carrière, et ce qui t’a relevé ?', 'The hardest moment of your career, and what got you back up?', 'O momento mais difícil da sua carreira, e o que te levantou?', '¿El momento más duro de tu carrera, y qué te levantó?', 'Il momento più duro della tua carriera, e cosa ti ha rialzato?', 'Der schwerste Moment deiner Karriere, und was dich wieder aufgerichtet hat?'),
    Q('Les trophées individuels, tu y penses ou seulement à l’équipe ?', 'Individual awards: do you think about them, or only about the team?', 'Prêmios individuais: você pensa neles ou só no time?', 'Los premios individuales: ¿piensas en ellos o solo en el equipo?', 'I premi individuali: ci pensi o pensi solo alla squadra?', 'Einzelauszeichnungen: denkst du daran oder nur an das Team?'),
  ],
  cause: [
    Q('Pourquoi cette cause compte autant pour toi ?', 'Why does this cause matter so much to you?', 'Por que essa causa importa tanto para você?', '¿Por qué esta causa te importa tanto?', 'Perché questa causa conta così tanto per te?', 'Warum liegt dir dieses Anliegen so am Herzen?'),
    Q('Un moment avec des enfants qui t’a marqué ?', 'A moment with children that stayed with you?', 'Um momento com crianças que te marcou?', '¿Un momento con niños que te marcó?', 'Un momento con dei bambini che ti è rimasto dentro?', 'Ein Moment mit Kindern, der dir im Gedächtnis geblieben ist?'),
    Q('Que doivent faire les footballeurs pour rendre ce qu’ils reçoivent ?', 'What should footballers do to give back what they receive?', 'O que os jogadores devem fazer para retribuir o que recebem?', '¿Qué deben hacer los futbolistas para devolver lo que reciben?', 'Cosa dovrebbero fare i calciatori per restituire ciò che ricevono?', 'Was sollten Fußballer tun, um zurückzugeben, was sie bekommen?'),
  ],
  general: [
    Q('Comment gères-tu la pression et les critiques ?', 'How do you deal with pressure and criticism?', 'Como você lida com a pressão e as críticas?', '¿Cómo llevas la presión y las críticas?', 'Come gestisci la pressione e le critiche?', 'Wie gehst du mit Druck und Kritik um?'),
    Q('Les réseaux sociaux : tu lis ce qu’on écrit sur toi ?', 'Social media: do you read what people write about you?', 'Redes sociais: você lê o que escrevem sobre você?', 'Redes sociales: ¿lees lo que escriben de ti?', 'Social: leggi quello che scrivono di te?', 'Soziale Medien: liest du, was über dich geschrieben wird?'),
    Q('Les footballeurs parlent-ils assez de santé mentale ?', 'Do footballers talk enough about mental health?', 'Os jogadores falam o suficiente sobre saúde mental?', '¿Hablan los futbolistas lo suficiente de salud mental?', 'I calciatori parlano abbastanza di salute mentale?', 'Reden Fußballer genug über psychische Gesundheit?'),
    Q('Ta journée off parfaite ?', 'Your perfect day off?', 'Seu dia de folga perfeito?', '¿Tu día libre perfecto?', 'La tua giornata libera perfetta?', 'Dein perfekter freier Tag?'),
  ],
};
for (const [theme, list] of Object.entries(INTERVIEW_MORE)) (INTERVIEW_QUESTIONS[theme] ||= []).push(...list);

// Questions liées à sa carrière (sans IA), posées quand la sauvegarde le permet (même id que dans
// src/world/interviewTopics.js). {N} un cap de buts, {K} les buts qui manquent, {X} un ancien club, {Y} le prochain
// adversaire, {T} sa sélection, {G} ses buts en carrière, {M} l’entraîneur, {C} le club.
const INTERVIEW_TOPIC_QUESTIONS = {
  career_number: [
    Q('{N} buts en carrière : qu’est-ce que ce chiffre représente pour toi ?', '{N} career goals: what does that number mean to you?', '{N} gols na carreira: o que esse número significa para você?', '{N} goles en tu carrera: ¿qué significa esa cifra para ti?', '{N} gol in carriera: cosa significa per te questo numero?', '{N} Karrieretore: Was bedeutet dir diese Zahl?'),
    Q('Tu viens de passer les {N} buts : à qui les dédies-tu ?', 'You have just passed {N} goals: who do you dedicate them to?', 'Você acabou de passar dos {N} gols: para quem você dedica?', 'Acabas de superar los {N} goles: ¿a quién se los dedicas?', 'Hai appena superato i {N} gol: a chi li dedichi?', 'Du hast gerade {N} Tore erreicht: Wem widmest du das?'),
  ],
  career_near: [
    Q('Plus que {K} but(s) avant les {N} : tu y penses sur le terrain ?', '{K} goal(s) to go until {N}: do you think about it on the pitch?', 'Faltam {K} gol(s) para os {N}: você pensa nisso em campo?', 'Te falta(n) {K} gol(es) para los {N}: ¿lo piensas en el campo?', 'Mancano {K} gol ai {N}: ci pensi in campo?', 'Noch {K} Tor(e) bis {N}: Denkst du auf dem Platz daran?'),
  ],
  favourite_goal: [
    Q('Sur tes {G} buts, lequel est ton préféré ?', 'Of your {G} goals, which is your favourite?', 'Dos seus {G} gols, qual é o seu favorito?', 'De tus {G} goles, ¿cuál es tu favorito?', 'Dei tuoi {G} gol, qual è il tuo preferito?', 'Welches deiner {G} Tore ist dein Lieblingstor?'),
  ],
  former_club_feel: [
    Q('Qu’est-ce que tu as gardé de tes années à {X} ?', 'What did you keep from your years at {X}?', 'O que você guardou dos seus anos no {X}?', '¿Qué te quedó de tus años en el {X}?', 'Cosa ti è rimasto degli anni al {X}?', 'Was hast du aus deinen Jahren bei {X} mitgenommen?'),
    Q('Si tu marquais contre {X}, tu célébrerais ?', 'If you scored against {X}, would you celebrate?', 'Se você marcasse contra o {X}, comemoraria?', 'Si marcaras contra el {X}, ¿lo celebrarías?', 'Se segnassi contro il {X}, esulteresti?', 'Würdest du jubeln, wenn du gegen {X} triffst?'),
  ],
  first_club: [
    Q('Qui croyait en toi à tes débuts à {X} ?', 'Who believed in you in your early days at {X}?', 'Quem acreditava em você no começo, no {X}?', '¿Quién creía en ti en tus inicios en el {X}?', 'Chi credeva in te agli inizi al {X}?', 'Wer hat in deinen Anfängen bei {X} an dich geglaubt?'),
  ],
  big_match_mood: [
    Q('Comment se vit la semaine avant d’affronter {Y} ?', 'What is the week like before facing {Y}?', 'Como é a semana antes de enfrentar o {Y}?', '¿Cómo se vive la semana antes de enfrentarse al {Y}?', 'Com’è la settimana prima di affrontare il {Y}?', 'Wie fühlt sich die Woche vor dem Spiel gegen {Y} an?'),
  ],
  country: [
    Q('Que ressens-tu pendant l’hymne avec {T} ?', 'What do you feel during the anthem with {T}?', 'O que você sente durante o hino com {T}?', '¿Qué sientes durante el himno con {T}?', 'Cosa provi durante l’inno con {T}?', 'Was fühlst du bei der Hymne mit {T}?'),
  ],
  world_cup: [
    Q('Ton premier souvenir de Coupe du monde, et ton rêve avec {T} ?', 'Your first World Cup memory, and your dream with {T}?', 'Sua primeira lembrança de Copa do Mundo, e seu sonho com {T}?', '¿Tu primer recuerdo de un Mundial, y tu sueño con {T}?', 'Il tuo primo ricordo di un Mondiale, e il tuo sogno con {T}?', 'Deine erste WM-Erinnerung, und dein Traum mit {T}?'),
  ],
  tactics_role: [
    Q('Qu’est-ce que {M} te demande, à toi précisément ?', 'What does {M} ask of you specifically?', 'O que {M} pede especificamente de você?', '¿Qué te pide {M} a ti en concreto?', 'Cosa ti chiede {M}, a te in particolare?', 'Was verlangt {M} speziell von dir?'),
  ],
  club_love: [
    Q('Que représente {C} pour toi aujourd’hui ?', 'What does {C} mean to you today?', 'O que o {C} representa para você hoje?', '¿Qué significa el {C} para ti hoy?', 'Cosa rappresenta il {C} per te oggi?', 'Was bedeutet dir {C} heute?'),
  ],
};

module.exports = { INTERVIEW_QUESTIONS, INTERVIEW_THEMES, INTERVIEW_TOPIC_QUESTIONS };
