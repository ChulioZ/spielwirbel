/* Spielwirbel – the „Was ist neu" entry list (issue #741).

   The content behind the /neu screen and the unseen dot on the account button.
   A CODE CONSTANT rather than an operator-authored table on purpose: an entry
   stored in the database would announce features a self-hoster's deployed
   version does not have, while a constant ships WITH the release it describes.
   So an older instance simply shows the list that shipped with it — no version
   negotiation, no "coming soon" entries.

   Kept dependency-free with the module.exports guard: lib/routes/account.js
   requires this file so the server, not the client, decides which revision a
   "seen" stamp records (.claude/rules/shared-constants-across-the-stack.md).

   Modelled on TERMS_CHANGELOG (lib/legal.js), which already solved this exact
   shape: newest first, the text inline in the entry rather than behind i18n keys
   — one entry is then one edit, and test/i18n-parity.test.js never has to care.
   Unlike TERMS_CHANGELOG it is NOT trimmed: it is kept as a growing history of
   what shipped (operator decision 2026-10-02; .claude/rules/keep-readme-current.md).

   EVERY SHIPPED LOCALE, INLINE (#1087). It was German and English only until the
   other seven had all shipped, at which point a reader who had switched the whole
   UI to Finnish or Korean opened „Was ist neu" and got English — the one screen
   in the app that did that. The design that keeps this list out of lang/*.js is
   also what kept anything from noticing, so test/news-locales.test.js derives the
   required set from public/js/locales.js: a tenth language cannot ship without
   its news, and an entry carrying an unknown code (a `kr:` typo) fails rather
   than silently falling back. Translate the product vocabulary the way the
   matching lang/<code>.js does — look Regal, Chronik, Pokale, Freundeskreis and
   Entdecken up in that table rather than translating them fresh, or the entry
   names a screen the reader cannot find. „Spielwirbel" and „Session" stay as
   they are in every language.

   THE BAR FOR ADDING AN ENTRY IS HIGH, and it is stated in
   .claude/rules/keep-readme-current.md: a genuinely new user-facing CAPABILITY,
   nothing else — or a change that moves numbers people have already seen (the
   score rework, #1706 + #1721), which would otherwise read as a bug. Every entry
   spends attention the Nutzungsbedingungen §11 terms notice also needs, so
   this list is a budget, not a log.

   EVERY ENTRY HAS A `kind` (#1281): 'new' for a capability that did not exist,
   'improved' for an existing one that now does more, 'fixed' for a repair big
   enough to clear the bar above (rare by construction). Der Tisch prints it as
   a „Neu / Besser / Behoben" badge (`news.kind.*` in lang/*.js); Klassisch
   does not render it. test/tisch-news-stats-disc.test.js makes it required. */

'use strict';

// Deliberately NOT seeded with past releases (same call TERMS_CHANGELOG made):
// seeding would dot every existing account about features most of them joined
// AFTER, which is the exact unearned interruption this design exists to avoid.
const NEWS = [
  /*
   * #1898, connecting an AI app over MCP. A new capability. The address is given
   * relative to "this website" because a self-hosted instance ships this list too.
   */
  {
    revision: '2026-12-25',
    kind: 'new',
    de: {
      title: "Spielwirbel mit deiner KI-App verbinden",
      body: "Wenn deine KI-App eigene Verbindungen über MCP zulässt, kannst du sie jetzt mit deinem Konto verbinden: Trag dort die Adresse dieser Website mit /mcp am Ende ein. Dann kannst du sie zum Beispiel fragen, welche Spiele ihr lange nicht gespielt habt, und auf Wunsch Spiele hinzufügen, Sessions starten, abstimmen und Ergebnisse eintragen lassen. Was sie darf, entscheidest du; löschen kann sie nichts. Trennen kannst du sie unter Konto, bei „Verbundene Apps“.",
    },
    en: {
      title: "Connect Spielwirbel to your AI app",
      body: "If your AI app lets you add your own connections over MCP, you can now connect it to your account: enter this website’s address there with /mcp at the end. You can then ask it, for example, which games you haven’t played for a while and, if you allow it, have it add games, start sessions, vote for you and record results. You decide what it may do; it can never delete anything. Disconnect it under Account, in “Connected apps”.",
    },
    es: {
      title: "Conecta Spielwirbel con tu aplicación de IA",
      body: "Si tu aplicación de IA permite añadir conexiones propias por MCP, ahora puedes conectarla a tu cuenta: introduce allí la dirección de este sitio web con /mcp al final. Después puedes preguntarle, por ejemplo, qué juegos no habéis jugado hace tiempo y, si lo permites, pedirle que añada juegos, inicie Sessions, vote por ti y registre resultados. Tú decides qué puede hacer; nunca puede borrar nada. La desconectas en Cuenta, en «Aplicaciones conectadas».",
    },
    fr: {
      title: "Connecte Spielwirbel à ton application d’IA",
      body: "Si ton application d’IA permet d’ajouter tes propres connexions via MCP, tu peux désormais la connecter à ton compte : saisis-y l’adresse de ce site suivie de /mcp. Tu peux ensuite lui demander, par exemple, à quels jeux vous n’avez pas joué depuis longtemps et, si tu l’autorises, lui faire ajouter des jeux, démarrer des Sessions, voter pour toi et enregistrer des résultats. Tu décides de ce qu’elle peut faire ; elle ne peut jamais rien supprimer. Pour la déconnecter : Compte, « Applications connectées ».",
    },
    it: {
      title: "Collega Spielwirbel alla tua app di IA",
      body: "Se la tua app di IA permette di aggiungere collegamenti propri tramite MCP, ora puoi collegarla al tuo account: inserisci lì l’indirizzo di questo sito con /mcp alla fine. Poi puoi chiederle, per esempio, a quali giochi non giocate da tempo e, se lo consenti, farle aggiungere giochi, avviare Session, votare per te e registrare risultati. Decidi tu che cosa può fare; non può mai eliminare nulla. La scolleghi in Account, sotto «App collegate».",
    },
    nl: {
      title: "Verbind Spielwirbel met je AI-app",
      body: "Als je AI-app eigen verbindingen via MCP toestaat, kun je die nu met je account verbinden: vul daar het adres van deze website in met /mcp erachter. Daarna kun je bijvoorbeeld vragen welke spellen jullie lang niet gespeeld hebben en, als je dat toestaat, spellen laten toevoegen, Sessions laten starten, voor je laten stemmen en uitslagen laten vastleggen. Jij beslist wat de app mag; verwijderen kan de app nooit iets. Verbreken doe je onder Account, bij ‘Verbonden apps’.",
    },
    pt: {
      title: "Liga o Spielwirbel à tua app de IA",
      body: "Se a tua app de IA permitir adicionar ligações próprias por MCP, já a podes ligar à tua conta: introduz lá o endereço deste site com /mcp no final. Depois podes perguntar-lhe, por exemplo, que jogos não jogam há muito tempo e, se o permitires, pedir-lhe que adicione jogos, inicie Sessions, vote por ti e registe resultados. Tu decides o que ela pode fazer; nunca pode apagar nada. Para a desligar, vai a Conta, em “Apps ligadas”.",
    },
    fi: {
      title: "Yhdistä Spielwirbel tekoälysovellukseesi",
      body: "Jos tekoälysovelluksesi sallii omien MCP-yhteyksien lisäämisen, voit nyt yhdistää sen tiliisi: anna siellä tämän sivuston osoite, jonka lopussa on /mcp. Sen jälkeen voit kysyä siltä esimerkiksi, mitä pelejä ette ole pelanneet pitkään aikaan, ja jos sallit sen, pyytää sitä lisäämään pelejä, aloittamaan Sessioneita, äänestämään puolestasi ja kirjaamaan tuloksia. Sinä päätät, mitä se saa tehdä; se ei voi koskaan poistaa mitään. Yhteyden katkaiset Tilissä kohdassa ”Yhdistetyt sovellukset”.",
    },
    ko: {
      title: "AI 앱에 Spielwirbel 연결하기",
      body: "AI 앱에서 MCP 연결을 직접 추가할 수 있다면 이제 내 계정에 연결할 수 있습니다. 앱에 이 웹사이트 주소 끝에 /mcp를 붙여 입력하세요. 그러면 예를 들어 오랫동안 하지 않은 게임이 무엇인지 물어볼 수 있고, 허용하면 게임 추가, Session 시작, 투표, 결과 기록도 맡길 수 있습니다. 무엇을 할 수 있는지는 직접 정하며, 앱은 아무것도 삭제할 수 없습니다. 연결은 계정의 ‘연결된 앱’에서 끊습니다.",
    },
  },
  /*
   * #1788, Spielwirbel-Rekorde. A new capability — and it changes what the
   * profile's medal means, so a user who knew their medals needs to read why
   * they moved (.claude/rules/keep-readme-current.md, „moves numbers people
   * have already seen"). Dated a day after the push entry so the dot lights
   * for accounts that already saw that one today.
   */
  {
    revision: '2026-11-27',
    kind: 'new',
    de: {
      title: "Spielwirbel-Rekorde",
      body: "Für jedes Spiel von BoardGameGeek gibt es jetzt einen Spielwirbel-Rekord: die beste persönliche Punktzahl aus allen Runden auf Spielwirbel. Du siehst ihn auf der Spielseite, am Ergebnis und in deinem Profil — nur den Wert, nie, wer ihn hält. Die Medaille im Profil steht deshalb jetzt für einen Spielwirbel-Rekord statt für den Rekord einer Runde; die Rekorde deiner Runden bleiben auf den Mitgliederseiten. Ein neues Abzeichen zählt die Spiele, in denen du einen aufgestellt hast.",
    },
    en: {
      title: "Spielwirbel records",
      body: "Every BoardGameGeek game now has a Spielwirbel record: the best personal score across all rounds on Spielwirbel. You see it on the game page, on the result and on your profile — just the value, never who holds it. So the medal on your profile now stands for a Spielwirbel record rather than a round's record; your rounds' records stay on the member pages. A new badge counts the games in which you set one.",
    },
    es: {
      title: "Récords Spielwirbel",
      body: "Cada juego de BoardGameGeek tiene ahora un récord Spielwirbel: la mejor puntuación personal de todos los grupos de Spielwirbel. Lo ves en la página del juego, en el resultado y en tu perfil; solo el valor, nunca quién lo tiene. Por eso la medalla de tu perfil indica ahora un récord Spielwirbel y no el récord de un grupo; los récords de tus grupos siguen en las páginas de los miembros. Una insignia nueva cuenta los juegos en los que lograste uno.",
    },
    fr: {
      title: "Records Spielwirbel",
      body: "Chaque jeu de BoardGameGeek a désormais un record Spielwirbel : le meilleur score personnel de tous les groupes sur Spielwirbel. Tu le vois sur la page du jeu, sur le résultat et sur ton profil — seulement la valeur, jamais qui le détient. La médaille de ton profil désigne donc maintenant un record Spielwirbel plutôt que le record d’un groupe ; les records de tes groupes restent sur les pages des membres. Un nouveau badge compte les jeux où tu en as établi un.",
    },
    it: {
      title: "Record Spielwirbel",
      body: "Ogni gioco di BoardGameGeek ha ora un record Spielwirbel: il miglior punteggio personale di tutti i gruppi su Spielwirbel. Lo vedi nella pagina del gioco, nel risultato e nel tuo profilo — solo il valore, mai chi lo detiene. Perciò la medaglia nel profilo ora indica un record Spielwirbel invece del record di un gruppo; i record dei tuoi gruppi restano nelle pagine dei membri. Un nuovo distintivo conta i giochi in cui ne hai stabilito uno.",
    },
    nl: {
      title: "Spielwirbel-records",
      body: "Elk spel van BoardGameGeek heeft nu een Spielwirbel-record: de beste persoonlijke score uit alle groepen op Spielwirbel. Je ziet het op de spelpagina, bij de uitslag en op je profiel — alleen de waarde, nooit wie het heeft. De medaille op je profiel staat daarom nu voor een Spielwirbel-record in plaats van het record van een groep; de records van je groepen blijven op de ledenpagina’s. Een nieuwe badge telt de spellen waarin jij er een neerzette.",
    },
    pt: {
      title: "Recordes Spielwirbel",
      body: "Cada jogo do BoardGameGeek tem agora um recorde Spielwirbel: a melhor pontuação pessoal de todos os grupos no Spielwirbel. Vês-o na página do jogo, no resultado e no teu perfil — só o valor, nunca quem o detém. Por isso, a medalha do teu perfil passa a indicar um recorde Spielwirbel em vez do recorde de um grupo; os recordes dos teus grupos continuam nas páginas dos membros. Uma nova insígnia conta os jogos em que fizeste um.",
    },
    fi: {
      title: "Spielwirbel-ennätykset",
      body: "Jokaisella BoardGameGeekin pelillä on nyt Spielwirbel-ennätys: paras henkilökohtainen tulos kaikista Spielwirbelin ryhmistä. Näet sen pelisivulla, tuloksissa ja profiilissasi — vain arvon, et koskaan sitä, kenen se on. Profiilisi mitali tarkoittaa siksi nyt Spielwirbel-ennätystä eikä ryhmän ennätystä; ryhmiesi ennätykset pysyvät jäsensivuilla. Uusi merkki laskee pelit, joissa teit sellaisen.",
    },
    ko: {
      title: "Spielwirbel 기록",
      body: "이제 BoardGameGeek의 모든 게임에 Spielwirbel 기록이 있습니다. Spielwirbel의 모든 모임에서 나온 최고 개인 점수입니다. 게임 페이지, 결과 화면, 프로필에서 볼 수 있으며, 값만 보이고 누가 가졌는지는 절대 보이지 않습니다. 그래서 프로필의 메달은 이제 모임 기록이 아니라 Spielwirbel 기록을 뜻합니다. 모임의 기록은 멤버 페이지에 그대로 있습니다. 새 배지는 내가 기록을 세운 게임 수를 셉니다.",
    },
  },
  /*
   * #1785, push notifications for new messages. A new capability.
   */
  {
    revision: '2026-11-26',
    kind: 'new',
    de: {
      title: "Benachrichtigungen bei neuen Nachrichten",
      body: "Unter Konto kannst du jetzt für jedes Gerät einschalten, dass es dich bei neuen Chat-Nachrichten, Kommentaren und Direktnachrichten benachrichtigt. Die Benachrichtigung nennt nur die Runde oder die Person, nie den Text. Mit der Glocke im Chat schaltest du einzelne Chats stumm. Auf iPhone und iPad klappt das, sobald Spielwirbel auf dem Home-Bildschirm liegt.",
    },
    en: {
      title: "Notifications for new messages",
      body: "Under Account you can now turn on, for each device, notifications about new chat messages, comments and direct messages. A notification names only the round or the person, never the text. The bell in a chat mutes that chat. On iPhone and iPad it works once Spielwirbel is on your home screen.",
    },
    es: {
      title: "Avisos de mensajes nuevos",
      body: "En Cuenta ahora puedes activar, para cada dispositivo, avisos de mensajes nuevos del chat, comentarios y mensajes directos. El aviso solo nombra el grupo o la persona, nunca el texto. La campana de un chat lo silencia. En iPhone y iPad funciona cuando Spielwirbel está en la pantalla de inicio.",
    },
    fr: {
      title: "Notifications pour les nouveaux messages",
      body: "Dans Compte, tu peux désormais activer, pour chaque appareil, les notifications des nouveaux messages du chat, des commentaires et des messages directs. La notification ne nomme que le groupe ou la personne, jamais le texte. La cloche d’un chat le met en sourdine. Sur iPhone et iPad, cela fonctionne dès que Spielwirbel est sur l’écran d’accueil.",
    },
    it: {
      title: "Notifiche per i nuovi messaggi",
      body: "In Account ora puoi attivare, per ogni dispositivo, le notifiche dei nuovi messaggi della chat, dei commenti e dei messaggi diretti. La notifica nomina solo il gruppo o la persona, mai il testo. La campanella di una chat la silenzia. Su iPhone e iPad funziona quando Spielwirbel è nella schermata Home.",
    },
    nl: {
      title: "Meldingen bij nieuwe berichten",
      body: "Onder Account kun je nu per apparaat meldingen inschakelen voor nieuwe chatberichten, reacties en directe berichten. Een melding noemt alleen de groep of de persoon, nooit de tekst. Met de bel in een chat demp je die chat. Op iPhone en iPad werkt het zodra Spielwirbel op je beginscherm staat.",
    },
    pt: {
      title: "Notificações de mensagens novas",
      body: "Em Conta, agora você pode ativar, para cada dispositivo, notificações de mensagens novas do chat, comentários e mensagens diretas. A notificação mostra só o grupo ou a pessoa, nunca o texto. O sino de um chat o silencia. No iPhone e no iPad funciona quando o Spielwirbel está na tela de início.",
    },
    fi: {
      title: "Ilmoitukset uusista viesteistä",
      body: "Tili-näkymässä voit nyt ottaa käyttöön ilmoitukset uusista chat-viesteistä, kommenteista ja yksityisviesteistä, laite kerrallaan. Ilmoitus kertoo vain porukan tai henkilön, ei koskaan tekstiä. Chatin kellosta mykistät sen. iPhonessa ja iPadissa tämä toimii, kun Spielwirbel on kotivalikossa.",
    },
    ko: {
      title: "새 메시지 알림",
      body: "이제 계정에서 기기마다 새 채팅 메시지, 댓글, 개인 메시지 알림을 켤 수 있어요. 알림에는 모임이나 사람 이름만 나오고 메시지 내용은 절대 나오지 않아요. 채팅의 종 아이콘으로 그 채팅만 알림을 끌 수 있어요. iPhone과 iPad에서는 Spielwirbel을 홈 화면에 추가하면 돼요.",
    },
  },
  /*
   * #1783, direct messages between friends. A new capability.
   */
  {
    revision: '2026-11-24',
    kind: 'new',
    de: {
      title: "Direktnachrichten unter Freund:innen",
      body: "Wer befreundet ist, kann sich jetzt direkt schreiben: Im Freundeskreis unter „Nachrichten“ steht eine Zeile pro Person, mit Punkt, wenn etwas Neues da ist. Lesen könnt nur ihr beide. Endet die Freundschaft, bleibt die Unterhaltung lesbar, Neues geht dann nicht mehr.",
    },
    en: {
      title: "Direct messages between friends",
      body: "Friends can now write to each other directly: on the Friends screen, under “Messages” there is one row per person, with a dot when something new has arrived. Only the two of you can read it. If the friendship ends, the conversation stays readable, but nothing new can be sent.",
    },
    es: {
      title: "Mensajes directos entre amigos",
      body: "Los amigos ahora pueden escribirse directamente: en Amigos, bajo «Mensajes», hay una fila por persona, con un punto cuando llega algo nuevo. Solo vosotros dos podéis leerlo. Si la amistad termina, la conversación sigue siendo legible, pero ya no se puede enviar nada nuevo.",
    },
    fr: {
      title: "Messages directs entre amis",
      body: "Les amis peuvent désormais s’écrire directement : dans Amis, sous « Messages », une ligne par personne, avec un point quand il y a du nouveau. Vous seuls pouvez la lire. Si l’amitié prend fin, la conversation reste lisible, mais plus rien de nouveau ne peut être envoyé.",
    },
    it: {
      title: "Messaggi diretti tra amici",
      body: "Gli amici ora possono scriversi direttamente: in Amici, sotto «Messaggi», c’è una riga per persona, con un punto quando arriva qualcosa di nuovo. Solo voi due potete leggerla. Se l’amicizia finisce, la conversazione resta leggibile, ma non si può più inviare niente di nuovo.",
    },
    nl: {
      title: "Directe berichten tussen vrienden",
      body: "Vrienden kunnen elkaar nu rechtstreeks schrijven: bij Vrienden, onder „Berichten”, staat één rij per persoon, met een stip als er iets nieuws is. Alleen jullie tweeën kunnen het lezen. Eindigt de vriendschap, dan blijft het gesprek leesbaar, maar kan er niets nieuws meer bij.",
    },
    pt: {
      title: "Mensagens diretas entre amigos",
      body: "Amigos agora podem trocar mensagens diretamente: em Amigos, na seção “Mensagens”, há uma linha por pessoa, com um ponto quando chega algo novo. Só vocês dois podem ler. Se a amizade terminar, a conversa continua legível, mas não é mais possível enviar nada novo.",
    },
    fi: {
      title: "Yksityisviestit kaverien kesken",
      body: "Kaverit voivat nyt kirjoittaa toisilleen suoraan: Kaverit-näkymän kohdassa ”Viestit” on rivi jokaiselle, ja piste kertoo, kun jotain uutta on tullut. Vain te kaksi voitte lukea sen. Jos ystävyys päättyy, keskustelu pysyy luettavana, mutta uutta ei voi enää lähettää.",
    },
    ko: {
      title: "친구끼리 개인 메시지",
      body: "이제 친구끼리 직접 메시지를 주고받을 수 있어요. 친구 화면의 “메시지”에 사람마다 한 줄씩 있고, 새 메시지가 오면 점이 표시돼요. 두 사람만 읽을 수 있어요. 친구 관계가 끝나도 대화는 계속 읽을 수 있지만 새 메시지는 보낼 수 없어요.",
    },
  },
  /*
   * #1756, a round read back in from its data export. A new capability.
   */
  {
    revision: '2026-11-23',
    kind: 'new',
    de: {
      title: "Runden aus einem Export holen",
      body: "Die ZIP-Datei aus „Daten exportieren“ bringt eine Runde jetzt auch wieder zurück: Beim Gründen einer neuen Runde liest „Aus Export importieren“ sie als neue Runde ein – hier, in einem anderen Konto oder auf einer anderen Spielwirbel-Instanz. Spiele, Sessions, Punkte und Bewertungen kommen mit; alle Plätze kommen ohne Kontoverknüpfung an.",
    },
    en: {
      title: "Bring rounds back from an export",
      body: "The zip from “Export data” now brings a round back as well: when you start a new round, “Bring in a round from a data export” reads it in as a new round – here, in another account, or on another Spielwirbel instance. Games, sessions, points and ratings come along; every seat arrives without an account link.",
    },
    es: {
      title: "Traer grupos desde una exportación",
      body: "El zip de «Exportar datos» ahora también trae un grupo de vuelta: al crear un grupo nuevo, «Traer un grupo desde una exportación de datos» lo carga como grupo nuevo, aquí, en otra cuenta o en otra instancia de Spielwirbel. Juegos, sesiones, puntos y valoraciones vienen con él; todas las plazas llegan sin cuenta vinculada.",
    },
    fr: {
      title: "Reprendre des groupes depuis un export",
      body: "Le zip de « Exporter les données » ramène désormais aussi un groupe : à la création d’un groupe, « Reprendre un groupe depuis un export de données » le charge comme nouveau groupe, ici, dans un autre compte ou sur une autre instance de Spielwirbel. Jeux, sessions, points et notes suivent ; chaque place arrive sans compte lié.",
    },
    it: {
      title: "Riportare gruppi da un’esportazione",
      body: "Lo zip di «Esporta i dati» ora riporta anche indietro un gruppo: quando crei un nuovo gruppo, «Riporta un gruppo da un’esportazione dei dati» lo carica come gruppo nuovo, qui, in un altro account o su un’altra istanza di Spielwirbel. Giochi, sessioni, punti e valutazioni arrivano con lui; ogni posto arriva senza account collegato.",
    },
    nl: {
      title: "Groepen terughalen uit een export",
      body: "De zip uit „Gegevens exporteren” brengt een groep nu ook weer terug: bij het starten van een nieuwe groep leest „Een groep binnenhalen uit een gegevensexport” hem in als nieuwe groep – hier, in een ander account of op een andere Spielwirbel-instantie. Spellen, sessies, punten en beoordelingen gaan mee; elke plek komt binnen zonder gekoppeld account.",
    },
    pt: {
      title: "Trazer grupos de uma exportação",
      body: "O zip de “Exportar dados” agora também traz um grupo de volta: ao criar um novo grupo, “Trazer um grupo de uma exportação de dados” carrega-o como grupo novo, aqui, em outra conta ou em outra instância do Spielwirbel. Jogos, sessões, pontos e avaliações vêm junto; todos os lugares chegam sem conta vinculada.",
    },
    fi: {
      title: "Porukat takaisin viennistä",
      body: "”Vie tiedot” -toiminnon zip-tiedosto tuo nyt porukan myös takaisin: uutta porukkaa aloittaessa ”Tuo porukka tietojen viennistä” lukee sen uudeksi porukaksi – täällä, toisella tilillä tai toisessa Spielwirbel-instanssissa. Pelit, sessiot, pisteet ja arviot tulevat mukana; jokainen paikka saapuu ilman tiliyhteyttä.",
    },
    ko: {
      title: "내보내기 파일에서 모임 되돌리기",
      body: "“데이터 내보내기”의 zip 파일로 이제 모임을 되돌릴 수도 있어요. 새 모임을 시작할 때 “데이터 내보내기 파일에서 모임 가져오기”를 누르면 새 모임으로 들어와요. 여기서든, 다른 계정이든, 다른 Spielwirbel 인스턴스든 돼요. 게임, 세션, 점수, 평가가 함께 오고, 모든 자리는 계정 연결 없이 들어와요.",
    },
  },
  /*
   * #1838, „Wie war's?" after a played session. A new capability, and it moves
   * shelf scores people have seen (they can now go DOWN), so the entry says so
   * (.claude/rules/keep-readme-current.md).
   */
  {
    revision: '2026-11-20',
    kind: 'new',
    de: {
      title: "Wie war's?",
      body: "Nach einer gespielten Session könnt ihr auf dem Ergebnis sagen, wie es war – mit denselben Gesichtern wie beim Abstimmen, ohne Zeitlimit und später noch änderbar. Was ihr sagt, zählt fürs Regal: Statt anzunehmen, dass ein gespieltes Spiel gut ankam, zählt eure Antwort. Deshalb können sich Scores im Regal jetzt auch nach unten bewegen.",
    },
    en: {
      title: "How was it?",
      body: "After a played session you can say on the result how it was – on the same faces as the vote, with no time limit, and you can change it later. What you say counts toward the shelf: instead of assuming a game you played went well, your answer counts. That is why shelf scores can now move down as well.",
    },
    es: {
      title: "¿Qué tal?",
      body: "Después de una sesión jugada podéis decir en el resultado qué tal fue, con las mismas caras que en la votación, sin límite de tiempo y pudiendo cambiarlo después. Lo que digáis cuenta para la estantería: en lugar de suponer que un juego jugado salió bien, cuenta vuestra respuesta. Por eso las puntuaciones de la estantería ahora también pueden bajar.",
    },
    fr: {
      title: "C’était comment ?",
      body: "Après une session jouée, vous pouvez dire sur le résultat comment c’était, avec les mêmes visages que pour le vote, sans limite de temps et modifiable plus tard. Ce que vous dites compte pour l’étagère : au lieu de supposer qu’un jeu joué s’est bien passé, c’est votre réponse qui compte. C’est pourquoi les scores de l’étagère peuvent désormais aussi baisser.",
    },
    it: {
      title: "Com’è andata?",
      body: "Dopo una sessione giocata potete dire sul risultato com’è andata, con le stesse facce del voto, senza limiti di tempo e modificabile in seguito. Quello che dite conta per lo scaffale: invece di supporre che un gioco giocato sia andato bene, conta la vostra risposta. Per questo i punteggi dello scaffale ora possono anche scendere.",
    },
    nl: {
      title: "Hoe was het?",
      body: "Na een gespeelde sessie kunnen jullie bij het resultaat zeggen hoe het was – met dezelfde gezichtjes als bij het stemmen, zonder tijdslimiet en later nog aan te passen. Wat jullie zeggen telt mee voor de kast: in plaats van aan te nemen dat een gespeeld spel goed viel, telt jullie antwoord. Daarom kunnen scores in de kast nu ook dalen.",
    },
    pt: {
      title: "Como foi?",
      body: "Depois de uma sessão jogada podem dizer no resultado como foi, com as mesmas caras da votação, sem limite de tempo e podendo mudar mais tarde. O que disserem conta para a estante: em vez de supor que um jogo jogado correu bem, conta a vossa resposta. Por isso as pontuações da estante agora também podem descer.",
    },
    fi: {
      title: "Millainen oli?",
      body: "Pelatun session jälkeen voitte kertoa tuloksessa, millainen se oli – samoilla kasvoilla kuin äänestyksessä, ilman aikarajaa ja myöhemmin muutettavissa. Vastauksenne lasketaan hyllyyn: oletuksen sijaan, että pelattu peli meni hyvin, lasketaan vastauksenne. Siksi hyllyn pisteet voivat nyt myös laskea.",
    },
    ko: {
      title: "어땠나요?",
      body: "플레이한 세션이 끝나면 결과 화면에서 어땠는지 투표와 같은 얼굴로 알려 줄 수 있어요. 시간 제한이 없고 나중에 바꿀 수도 있어요. 답한 내용은 선반 점수에 반영돼요. 플레이한 게임이 좋았을 거라고 가정하는 대신 여러분의 답이 반영되기 때문에, 이제 선반 점수가 내려갈 수도 있어요.",
    },
  },
  /*
   * #1830, „Wer zu kurz kommt, ist dran" redefined. Not a new capability, but it
   * moves result numbers people have seen and removes a Pokale list, so it earns
   * an `improved` entry (.claude/rules/keep-readme-current.md).
   */
  {
    revision: '2026-11-18',
    kind: 'new',
    de: {
      title: 'Könnte dir gefallen',
      body: 'Kennst du ein Spiel noch nicht, hilft dir die Abstimmungskarte jetzt mit einer leisen Zeile: Ähnelt es Spielen, die du in eurer Runde gern magst, nennt sie bis zu zwei davon, etwa „Könnte dir gefallen – wie Patchwork und Azul". Sie erscheint, sobald du ein paar Spiele bewertet hast, nur für dich und nie mit einer Zahl.',
    },
    en: {
      title: 'You might like this',
      body: 'When you don’t know a game yet, the vote card now helps with one quiet line: if it resembles games you like in your round, it names up to two of them, like “You might like this – like Patchwork and Azul”. It appears once you have rated a few games, only for you, and never with a number.',
    },
    es: {
      title: 'Podría gustarte',
      body: 'Si todavía no conoces un juego, la tarjeta de votación te ayuda ahora con una línea discreta: si se parece a juegos que te gustan en vuestro grupo, nombra hasta dos, por ejemplo «Podría gustarte: se parece a Patchwork y Azul». Aparece cuando ya has valorado unos cuantos juegos, solo para ti y nunca con un número.',
    },
    fr: {
      title: 'Pourrait te plaire',
      body: 'Quand tu ne connais pas encore un jeu, la carte de vote t’aide désormais d’une ligne discrète : s’il ressemble à des jeux que tu aimes dans votre groupe, elle en nomme jusqu’à deux, par exemple « Pourrait te plaire – comme Patchwork et Azul ». Elle apparaît dès que tu as noté quelques jeux, rien que pour toi et jamais avec un chiffre.',
    },
    it: {
      title: 'Potrebbe piacerti',
      body: 'Se non conosci ancora un gioco, la carta di voto ora ti aiuta con una riga discreta: se somiglia a giochi che ti piacciono nel vostro gruppo, ne nomina fino a due, per esempio «Potrebbe piacerti – come Patchwork e Azul». Compare quando hai già valutato qualche gioco, solo per te e mai con un numero.',
    },
    nl: {
      title: 'Misschien iets voor jou',
      body: 'Ken je een spel nog niet, dan helpt de stemkaart je nu met één rustige regel: lijkt het op spellen die je in jullie groep graag speelt, dan noemt hij er tot twee, bijvoorbeeld „Misschien iets voor jou – zoals Patchwork en Azul". Hij verschijnt zodra je een paar spellen hebt beoordeeld, alleen voor jou en nooit met een getal.',
    },
    pt: {
      title: 'Talvez você goste',
      body: 'Quando ainda não conhece um jogo, o cartão de votação agora ajuda com uma linha discreta: se ele se parece com jogos de que você gosta no seu grupo, nomeia até dois, por exemplo «Talvez você goste – parecido com Patchwork e Azul». Aparece depois de avaliar alguns jogos, só para você e nunca com um número.',
    },
    fi: {
      title: 'Voisit pitää tästä',
      body: 'Kun et vielä tunne peliä, äänestyskortti auttaa nyt yhdellä hillityllä rivillä: jos peli muistuttaa porukkanne pelejä, joista pidät, se mainitsee niistä enintään kaksi, esimerkiksi ”Voisit pitää tästä – kuten Patchwork ja Azul”. Rivi näkyy, kun olet arvioinut muutaman pelin, vain sinulle eikä koskaan numeroiden kanssa.',
    },
    ko: {
      title: '마음에 드실 수도 있어요',
      body: '아직 모르는 게임이라면 이제 투표 카드가 조용한 한 줄로 도와드려요. 모임에서 좋아하신 게임과 비슷하면 그중 최대 두 개를 알려 줘요. 예: „Patchwork 그리고 Azul 같은 게임이라 마음에 드실 수도 있어요". 몇 가지 게임을 평가하고 나면 나타나고, 본인에게만 보이며 숫자는 절대 표시되지 않아요.',
    },
  },
  {
    revision: '2026-11-17',
    kind: 'new',
    de: {
      title: 'Ein Satz zu jedem Spiel',
      body: 'Schreibt zu einem Spiel einen kurzen Satz in euren eigenen Worten, etwa „Würfel als Arbeiter, fies, 45 min". Er steht beim Abstimmen unter dem Titel, auch über den geteilten Link, sodass alle wissen, worum es geht, bevor sie bewerten. Ihr tragt ihn auf der Seite des Spiels ein oder gleich beim Hinzufügen.',
    },
    en: {
      title: 'One sentence for every game',
      body: 'Write a short line about a game in your own words, like “dice as workers, mean, 45 min”. It shows under the title while voting, on the shared link too, so everyone knows what a game is before rating it. Add it on the game’s page or right when you add the game.',
    },
    es: {
      title: 'Una frase para cada juego',
      body: 'Escribid una frase corta sobre un juego con vuestras propias palabras, por ejemplo «dados como trabajadores, malvado, 45 min». Aparece bajo el título al votar, también en el enlace compartido, para que todos sepan de qué va antes de valorarlo. Se añade en la página del juego o al añadirlo.',
    },
    fr: {
      title: 'Une phrase pour chaque jeu',
      body: 'Écrivez une courte phrase sur un jeu avec vos propres mots, par exemple « des dés comme ouvriers, méchant, 45 min ». Elle s’affiche sous le titre pendant le vote, y compris via le lien partagé, pour que chacun sache de quoi il s’agit avant de noter. Ajoutez-la sur la page du jeu ou dès son ajout.',
    },
    it: {
      title: 'Una frase per ogni gioco',
      body: 'Scrivete una breve frase su un gioco con parole vostre, per esempio «dadi come lavoratori, cattivo, 45 min». Compare sotto il titolo durante il voto, anche tramite il link condiviso, così tutti sanno di cosa si tratta prima di valutare. La aggiungete nella pagina del gioco o subito quando lo inserite.',
    },
    nl: {
      title: 'Eén zin bij elk spel',
      body: 'Schrijf in je eigen woorden een korte zin over een spel, bijvoorbeeld „dobbelstenen als arbeiders, gemeen, 45 min". Die staat bij het stemmen onder de titel, ook via de gedeelde link, zodat iedereen weet waar het over gaat voordat hij beoordeelt. Je vult hem in op de pagina van het spel of meteen bij het toevoegen.',
    },
    pt: {
      title: 'Uma frase para cada jogo',
      body: 'Escrevam uma frase curta sobre um jogo, com as vossas palavras, por exemplo «dados como trabalhadores, maldoso, 45 min». Aparece por baixo do título ao votar, também pelo link partilhado, para que todos saibam do que se trata antes de avaliar. Adiciona-se na página do jogo ou logo ao adicioná-lo.',
    },
    fi: {
      title: 'Yksi lause jokaiselle pelille',
      body: 'Kirjoittakaa pelistä lyhyt lause omin sanoin, esimerkiksi ”nopat työläisinä, ilkeä, 45 min”. Se näkyy äänestäessä otsikon alla, myös jaetun linkin kautta, joten kaikki tietävät, mistä on kyse, ennen kuin arvioivat. Lisäätte sen pelin sivulla tai heti peliä lisätessä.',
    },
    ko: {
      title: '게임마다 한 문장',
      body: '게임을 여러분의 말로 짧게 한 문장으로 소개해 보세요. 예: „주사위가 일꾼, 얄밉다, 45분". 투표할 때 제목 아래에 표시되고 공유 링크에서도 보이니, 모두가 평가하기 전에 어떤 게임인지 알 수 있어요. 게임 페이지에서 쓰거나 게임을 추가할 때 바로 쓸 수 있어요.',
    },
  },
  {
    revision: '2026-11-15',
    kind: 'improved',
    de: {
      title: '„Wer zu kurz kommt, ist dran" neu gedacht',
      body: 'Die Einstellung achtet jetzt darauf, wie euch die zuletzt gespielten Spiele gefallen haben. Wer Spiele erwischt hat, die keinen Spaß gemacht haben, bekommt in der nächsten Session mehr Mitsprache: Die eigene Stimme zählt mehr, und die eigenen Lieblingsspiele werden eher gezogen. Lobby und Ergebnis sagen, wer das ist. Deshalb kann ein Ergebnis anders ausfallen als der reine Durchschnitt. Die Rückblick-Liste „Wessen Favoriten auf den Tisch kommen" ist dafür weggefallen.',
    },
    en: {
      title: '„Wer zu kurz kommt, ist dran" rethought',
      body: 'The setting now looks at how you liked the games you played lately. Whoever got stuck with games they did not enjoy gets more say in the next session: their vote counts for more, and their favourites are likelier to be drawn. The lobby and the result say who that is, so a result can differ from the plain average. The Rückblick list of whose favourites reach the table has gone in exchange.',
    },
    es: {
      title: '„Wer zu kurz kommt, ist dran", repensado',
      body: 'El ajuste ahora tiene en cuenta cuánto os gustaron los últimos juegos. Quien jugó a juegos que no le gustaron tiene más voz en la siguiente sesión: su voto cuenta más y sus favoritos tienen más opciones en el sorteo. La sala y el resultado dicen quién es, así que un resultado puede diferir de la media simple. A cambio desaparece la lista del resumen de quién ve sus favoritos en la mesa.',
    },
    fr: {
      title: '« Wer zu kurz kommt, ist dran » repensé',
      body: 'Le réglage tient désormais compte de ce que vous avez pensé des derniers jeux joués. Qui est tombé sur des jeux qui ne lui ont pas plu a davantage voix au chapitre à la session suivante : son vote compte plus et ses favoris ont plus de chances d’être tirés. Le salon et le résultat disent de qui il s’agit, donc un résultat peut différer de la simple moyenne. En contrepartie, la liste du bilan sur les favoris qui arrivent sur la table disparaît.',
    },
    it: {
      title: '„Wer zu kurz kommt, ist dran" ripensato',
      body: 'L’impostazione ora guarda a quanto vi sono piaciuti gli ultimi giochi. Chi si è ritrovato con giochi che non gli sono piaciuti ha più voce in capitolo nella sessione successiva: il suo voto conta di più e i suoi preferiti hanno più probabilità di essere estratti. La sala e il risultato dicono chi è, quindi un risultato può differire dalla semplice media. In cambio sparisce l’elenco del riepilogo sui preferiti che arrivano in tavola.',
    },
    nl: {
      title: '„Wer zu kurz kommt, ist dran" herzien',
      body: 'De instelling kijkt nu naar hoe jullie de laatst gespeelde spellen vonden. Wie spellen trof die niet bevielen, krijgt in de volgende sessie meer inspraak: die stem telt zwaarder en de eigen favorieten worden eerder getrokken. De lobby en de uitslag zeggen wie dat is, dus een uitslag kan afwijken van het gewone gemiddelde. Daarvoor is de terugbliklijst over wiens favorieten op tafel komen verdwenen.',
    },
    pt: {
      title: '„Wer zu kurz kommt, ist dran" repensado',
      body: 'A definição agora tem em conta o quanto gostaram dos últimos jogos. Quem apanhou jogos de que não gostou tem mais voz na sessão seguinte: o seu voto conta mais e os seus favoritos têm mais chance de ser sorteados. A sala e o resultado dizem quem é, por isso um resultado pode diferir da média simples. Em troca, desaparece a lista do resumo sobre de quem são os favoritos que chegam à mesa.',
    },
    fi: {
      title: '„Wer zu kurz kommt, ist dran" uudistettu',
      body: 'Asetus katsoo nyt, miten viimeksi pelatut pelit maistuivat. Se, joka joutui pelaamaan pelejä, joista ei pitänyt, saa seuraavassa sessiossa enemmän sananvaltaa: hänen äänensä painaa enemmän ja hänen suosikkinsa arvotaan todennäköisemmin. Aula ja tulos kertovat, kuka se on, joten tulos voi poiketa pelkästä keskiarvosta. Vastineeksi katsauksen lista siitä, kenen suosikit päätyvät pöytään, on poistettu.',
    },
    ko: {
      title: '„Wer zu kurz kommt, ist dran" 새로워졌어요',
      body: '이제 이 설정은 최근에 플레이한 게임이 얼마나 마음에 들었는지를 봐요. 별로였던 게임을 하게 된 사람은 다음 세션에서 발언권이 더 커져요. 그 사람의 표가 더 무겁게 반영되고 최애 게임이 뽑힐 확률도 높아져요. 대기실과 결과 화면에서 누구인지 알려 주므로 결과가 단순 평균과 다를 수 있어요. 대신 돌아보기의 „누구의 최애가 테이블에 오르나요" 목록은 없어졌어요.',
    },
  },
  /*
   * #1774, session photos. A capability that did not exist: the Chronik held
   * only numbers, never the evening itself.
   */
  {
    revision: '2026-11-14',
    kind: 'new',
    de: {
      title: 'Ein Foto pro Session',
      body: 'Unter dem Ergebnis einer gespielten Session könnt ihr jetzt ein Foto speichern, etwa vom Tisch oder vom Spielbrett am Ende. In der Chronik erscheint es als Vorschaubild der Session. Sehen können es nur die, mit denen die Runde geteilt ist, und Standortdaten im Bild werden vor dem Speichern entfernt. Fragt vorher alle, die darauf zu sehen sind.',
    },
    en: {
      title: 'One photo per session',
      body: 'Under the result of a played session you can now keep a photo, say of the table or the board at the end. The Chronik shows it as the session’s thumbnail. Only the people the round is shared with can see it, and location data in the picture is removed before it is stored. Ask everyone in the picture first.',
    },
    es: {
      title: 'Una foto por sesión',
      body: 'Bajo el resultado de una sesión jugada ya podéis guardar una foto, por ejemplo de la mesa o del tablero al final. En el historial aparece como miniatura de la sesión. Solo la ven las personas con quienes se comparte el grupo, y los datos de ubicación de la imagen se eliminan antes de guardarla. Preguntad antes a todas las personas que salen en ella.',
    },
    fr: {
      title: 'Une photo par session',
      body: 'Sous le résultat d’une session jouée, vous pouvez désormais garder une photo, par exemple de la table ou du plateau à la fin. L’historique l’affiche comme vignette de la session. Seules les personnes avec qui le groupe est partagé la voient, et les données de localisation de l’image sont retirées avant l’enregistrement. Demandez d’abord à toutes les personnes visibles dessus.',
    },
    it: {
      title: 'Una foto per sessione',
      body: 'Sotto il risultato di una sessione giocata ora potete salvare una foto, ad esempio del tavolo o del tabellone alla fine. Nella cronologia compare come anteprima della sessione. La vedono solo le persone con cui è condiviso il gruppo, e i dati di posizione dell’immagine vengono rimossi prima del salvataggio. Chiedete prima a tutte le persone ritratte.',
    },
    nl: {
      title: 'Eén foto per sessie',
      body: 'Onder de uitslag van een gespeelde sessie kunnen jullie nu een foto bewaren, bijvoorbeeld van de tafel of van het bord aan het eind. De geschiedenis toont hem als miniatuur van de sessie. Alleen wie de groep met jullie deelt kan hem zien, en locatiegegevens in de foto worden vóór het opslaan verwijderd. Vraag het eerst aan iedereen die erop staat.',
    },
    pt: {
      title: 'Uma foto por sessão',
      body: 'Debaixo do resultado de uma sessão jogada já podem guardar uma foto, por exemplo da mesa ou do tabuleiro no fim. No histórico aparece como miniatura da sessão. Só a veem as pessoas com quem o grupo é partilhado, e os dados de localização da imagem são removidos antes de ser guardada. Perguntem antes a todas as pessoas que aparecem nela.',
    },
    fi: {
      title: 'Yksi kuva sessiota kohti',
      body: 'Pelatun session tuloksen alle voi nyt tallentaa kuvan, esimerkiksi pöydästä tai pelilaudasta lopussa. Historiassa se näkyy session pikkukuvana. Kuvan näkevät vain ne, joiden kanssa porukka on jaettu, ja kuvan sijaintitiedot poistetaan ennen tallennusta. Kysykää ensin kaikilta, jotka näkyvät kuvassa.',
    },
    ko: {
      title: '세션마다 사진 한 장',
      body: '플레이한 세션의 결과 아래에 이제 사진을 한 장 저장할 수 있어요. 테이블이나 마지막 게임판을 찍어 보세요. 기록에서는 세션의 미리보기 이미지로 보여요. 모임을 공유받은 사람만 볼 수 있고, 사진에 담긴 위치 정보는 저장하기 전에 지워져요. 사진에 나온 모든 사람에게 먼저 물어봐 주세요.',
    },
  },
  /*
   * #1780, scoring categories. A capability that did not exist: a game scored in
   * categories had to be added up on paper before the total could be typed.
   */
  {
    revision: '2026-11-13',
    kind: 'new',
    de: {
      title: 'Punkte nach Kategorien',
      body: 'Auf der Seite eines Spiels legt ihr unter „Wertungskategorien" seine Wertung fest, etwa Vögel, Eier und Boni. Beim Punkte-Eintragen gibt es dann ein Feld pro Kategorie und Person, die Summe rechnet die App. Jede Kategorie hat ihren eigenen Rekord, und eure Bestleistungen zeigen sie einzeln.',
    },
    en: {
      title: 'Points by category',
      body: 'On a game’s page, „Scoring categories" sets up how it is scored, say birds, eggs and bonuses. Entering points then gives one field per category and person, and the app adds them up. Every category has its own record, and your personal bests show each one.',
    },
    es: {
      title: 'Puntos por categoría',
      body: 'En la página de un juego, «Categorías de puntuación» define cómo se puntúa, por ejemplo aves, huevos y bonificaciones. Al anotar los puntos hay un campo por categoría y persona, y la app hace la suma. Cada categoría tiene su propio récord, y vuestras mejores marcas las muestran una a una.',
    },
    fr: {
      title: 'Des points par catégorie',
      body: 'Sur la page d’un jeu, « Catégories de score » définit son décompte, par exemple oiseaux, œufs et bonus. La saisie des points propose alors un champ par catégorie et par personne, et l’app fait la somme. Chaque catégorie a son propre record, et vos meilleures performances les détaillent.',
    },
    it: {
      title: 'Punti per categoria',
      body: 'Nella pagina di un gioco, «Categorie di punteggio» stabilisce come si conta, ad esempio uccelli, uova e bonus. Inserendo i punti c’è poi un campo per categoria e persona, e la somma la fa l’app. Ogni categoria ha il suo record, e i vostri migliori risultati le mostrano una per una.',
    },
    nl: {
      title: 'Punten per categorie',
      body: 'Op de pagina van een spel leggen jullie onder „Scorecategorieën" de telling vast, bijvoorbeeld vogels, eieren en bonussen. Bij het invoeren van punten krijg je dan één veld per categorie en persoon, en de app telt op. Elke categorie heeft een eigen record, en jullie persoonlijke records tonen ze apart.',
    },
    pt: {
      title: 'Pontos por categoria',
      body: 'Na página de um jogo, «Categorias de pontuação» define como se pontua, por exemplo aves, ovos e bónus. Ao registar os pontos há um campo por categoria e pessoa, e a app faz a soma. Cada categoria tem o seu próprio recorde, e os vossos melhores resultados mostram-nas uma a uma.',
    },
    fi: {
      title: 'Pisteet luokittain',
      body: 'Pelin sivulla ”Pisteluokat” määrittää, miten peli pisteytetään, esimerkiksi linnut, munat ja bonukset. Pisteitä syötettäessä saat sitten kentän jokaista luokkaa ja pelaajaa kohti, ja sovellus laskee summan. Jokaisella luokalla on oma ennätyksensä, ja omat parhaat tuloksenne näyttävät ne erikseen.',
    },
    ko: {
      title: '항목별 점수',
      body: '게임 페이지의 ‘점수 항목’에서 새, 알, 보너스처럼 점수 계산 방식을 정해 두세요. 점수를 입력할 때 항목과 사람마다 칸이 생기고, 합계는 앱이 계산해요. 항목마다 따로 기록이 있고, 개인 최고 기록에서도 항목별로 볼 수 있어요.',
    },
  },
  /*
   * #1779, group challenges. A capability that did not exist: a round could only
   * look back at what it played, never set itself a goal to play towards.
   */
  {
    revision: '2026-11-13',
    kind: 'new',
    de: {
      title: 'Challenges für die ganze Runde',
      body: 'Unter Pokale startet ihr jetzt eine Challenge mit Frist: Spiele, die noch nie auf dem Tisch waren, einmal durchs ganze Regal, eine Zahl an Sessions oder verschiedenen Spielen. Der Fortschritt steht unter Start und zählt jede Session, die ihr ab dem Start spielt.',
    },
    en: {
      title: 'Challenges for the whole round',
      body: 'Under Trophies you can now start a challenge with a deadline: games that have never been on the table, once through the whole shelf, a number of sessions or of different games. The progress shows on the Start tab and counts every session you play from the start.',
    },
    es: {
      title: 'Retos para todo el grupo',
      body: 'En Trofeos podéis empezar ahora un reto con plazo: juegos que nunca han salido a la mesa, toda la estantería una vez, un número de sesiones o de juegos distintos. El progreso aparece en Inicio y cuenta cada sesión que juguéis desde el comienzo.',
    },
    fr: {
      title: 'Des défis pour tout le groupe',
      body: 'Dans Trophées, vous pouvez désormais lancer un défi avec une échéance : des jeux jamais sortis, toute l’étagère une fois, un nombre de sessions ou de jeux différents. La progression s’affiche dans Démarrer et compte chaque session jouée depuis le lancement.',
    },
    it: {
      title: 'Sfide per tutto il gruppo',
      body: 'In Trofei ora potete avviare una sfida con scadenza: giochi mai portati in tavola, tutto lo scaffale una volta, un numero di sessioni o di giochi diversi. Il progresso compare in Avvia e conta ogni sessione giocata dall’avvio.',
    },
    nl: {
      title: 'Uitdagingen voor de hele groep',
      body: 'Onder Trofeeën starten jullie nu een uitdaging met een deadline: spellen die nog nooit op tafel lagen, de hele kast één keer, een aantal sessies of verschillende spellen. De voortgang staat bij Start en telt elke sessie die jullie vanaf de start spelen.',
    },
    pt: {
      title: 'Desafios para todo o grupo',
      body: 'Em Troféus vocês podem agora começar um desafio com prazo: jogos que nunca foram à mesa, a estante inteira uma vez, um número de sessões ou de jogos diferentes. O progresso aparece em Início e conta cada sessão jogada a partir do início.',
    },
    fi: {
      title: 'Haasteita koko porukalle',
      body: 'Palkinnot-osiossa voitte nyt aloittaa haasteen määräajalla: pelejä, jotka eivät ole koskaan olleet pöydällä, koko hylly kerran tai tietty määrä sessioita tai eri pelejä. Edistyminen näkyy Aloitus-osiossa ja laskee jokaisen session aloituksesta lähtien.',
    },
    ko: {
      title: '모임 전체를 위한 챌린지',
      body: '이제 트로피 탭에서 기한이 있는 챌린지를 시작할 수 있어요. 한 번도 안 해 본 게임, 선반 전체 한 번씩, 정해 둔 세션 수나 서로 다른 게임 수 중에서 고르세요. 진행 상황은 시작 탭에 보이고, 시작한 뒤에 하는 모든 세션이 반영돼요.',
    },
  },
  /*
   * #1781, the round chat. A capability that did not exist: a round's people
   * coordinated around it somewhere else entirely.
   */
  {
    revision: '2026-11-12',
    kind: 'new',
    de: {
      title: 'Ein Chat für jede Runde',
      body: 'Jede Runde hat jetzt den Bereich „Chat“: Alle mit Zugriff auf die Runde schreiben dort, wer was mitbringt oder was ihr als Nächstes ausprobiert. Ein Punkt am Chat und an der Runde zeigt neue Nachrichten, eigene Nachrichten lassen sich bearbeiten und löschen.',
    },
    en: {
      title: 'A chat for every round',
      body: 'Every round now has a “Chat” section: everyone with access to the round can write there – who brings what, what to try next. A dot on the chat and on the round shows new messages, and you can edit and delete your own.',
    },
    es: {
      title: 'Un chat para cada grupo',
      body: 'Cada grupo tiene ahora la sección «Chat»: todas las personas con acceso escriben ahí quién trae qué o qué probaréis después. Un punto en el chat y en el grupo marca los mensajes nuevos, y los tuyos se pueden editar y eliminar.',
    },
    fr: {
      title: 'Un chat pour chaque groupe',
      body: 'Chaque groupe a désormais une section « Chat » : toutes les personnes qui y ont accès peuvent y écrire qui apporte quoi ou ce que vous essaierez ensuite. Un point sur le chat et sur le groupe signale les nouveaux messages, et vous pouvez modifier et supprimer les vôtres.',
    },
    it: {
      title: 'Una chat per ogni gruppo',
      body: 'Ogni gruppo ha ora la sezione «Chat»: tutte le persone con accesso possono scrivere lì chi porta cosa o cosa provare la prossima volta. Un punto sulla chat e sul gruppo segnala i nuovi messaggi, e i tuoi si possono modificare ed eliminare.',
    },
    nl: {
      title: 'Een chat voor elke groep',
      body: 'Elke groep heeft nu het onderdeel „Chat”: iedereen met toegang schrijft daar wie wat meeneemt of wat jullie hierna proberen. Een stip op de chat en op de groep toont nieuwe berichten, en je eigen berichten kun je bewerken en verwijderen.',
    },
    pt: {
      title: 'Um chat para cada grupo',
      body: 'Cada grupo tem agora a seção “Chat”: todas as pessoas com acesso escrevem ali quem traz o quê ou o que vocês vão experimentar depois. Um ponto no chat e no grupo mostra as mensagens novas, e as suas você pode editar e excluir.',
    },
    fi: {
      title: 'Oma chat jokaiselle porukalle',
      body: 'Jokaisella porukalla on nyt ”Chat”-osio: kaikki, joilla on pääsy porukkaan, voivat kirjoittaa sinne, kuka tuo mitä tai mitä kokeilette seuraavaksi. Piste chatissa ja porukassa kertoo uusista viesteistä, ja omia viestejä voi muokata ja poistaa.',
    },
    ko: {
      title: '모임마다 채팅이 생겼어요',
      body: '이제 모든 모임에 ‘채팅’이 있어요. 모임에 접근할 수 있는 모든 사람이 누가 무엇을 가져올지, 다음에 무엇을 해 볼지 이야기할 수 있어요. 채팅과 모임에 표시되는 점으로 새 메시지를 알 수 있고, 내 메시지는 수정하고 삭제할 수 있어요.',
    },
  },
  /*
   * #1775, lent boxes. A capability that did not exist: a box lent to a friend
   * stayed in the draw and nothing said who had it.
   */
  {
    revision: '2026-11-10',
    kind: 'new',
    de: {
      title: 'Wer hat gerade unser Spiel?',
      body: 'Auf der Spielseite steht unter „…“ jetzt „Verliehen“: Wählt jemanden aus der Runde oder tippt einen Namen ein. Ein verliehenes Spiel wird nicht mehr ausgelost – außer ihr schaltet beim Auslosen „Verliehene Spiele mitwirbeln“ ein –, die Chronik merkt sich, wann es ging und zurückkam, und nach acht Wochen erinnert die Kümmerliste daran.',
    },
    en: {
      title: 'Who has our game right now?',
      body: 'A game’s page now has “Lent out” under “…”: pick someone from the round or type a name. A lent game is no longer drawn – unless you turn on “Include lent games” when drawing –, History records when it left and came back, and after eight weeks “Loose ends” reminds you.',
    },
    es: {
      title: '¿Quién tiene ahora nuestro juego?',
      body: 'En la página del juego, bajo «…», ahora está «Prestado»: elige a alguien de la ronda o escribe un nombre. Un juego prestado ya no sale en el sorteo – salvo que actives «Incluir juegos prestados» al sortear –, el Historial guarda cuándo se fue y cuándo volvió, y a las ocho semanas «Cabos sueltos» te lo recuerda.',
    },
    fr: {
      title: 'Qui a notre jeu en ce moment ?',
      body: 'La page d’un jeu propose désormais « Prêté » sous « … » : choisissez quelqu’un de la ronde ou saisissez un nom. Un jeu prêté n’est plus tiré au sort – sauf si vous activez « Inclure les jeux prêtés » au tirage –, l’Historique garde quand il est parti et revenu, et au bout de huit semaines « À régler » vous le rappelle.',
    },
    it: {
      title: 'Chi ha adesso il nostro gioco?',
      body: 'Nella pagina del gioco, sotto «…», ora c’è «Prestato»: scegli qualcuno del giro o scrivi un nome. Un gioco prestato non viene più estratto – a meno che non attivi «Includi i giochi prestati» al sorteggio –, la Cronologia ricorda quando è partito e tornato, e dopo otto settimane «Cose da sistemare» te lo ricorda.',
    },
    nl: {
      title: 'Wie heeft ons spel nu?',
      body: 'Op de pagina van een spel staat onder „…” nu „Uitgeleend”: kies iemand uit de ronde of typ een naam. Een uitgeleend spel wordt niet meer geloot – tenzij je bij het loten „Uitgeleende spellen meenemen” aanzet –, de Geschiedenis onthoudt wanneer het vertrok en terugkwam, en na acht weken herinneren „Losse eindjes” je eraan.',
    },
    pt: {
      title: 'Quem tem agora o nosso jogo?',
      body: 'Na página do jogo, em «…», há agora «Emprestado»: escolhe alguém da roda ou escreve um nome. Um jogo emprestado já não entra no sorteio – a não ser que ligues «Incluir jogos emprestados» ao sortear –, o Histórico regista quando saiu e voltou, e ao fim de oito semanas «Pontas soltas» lembra-te.',
    },
    fi: {
      title: 'Kenellä pelimme on nyt?',
      body: 'Pelin sivulla on nyt ”…”-valikossa ”Lainaa”: valitse joku porukasta tai kirjoita nimi. Lainassa olevaa peliä ei enää arvota – ellet arvonnassa kytke päälle ”Ota lainatut pelit mukaan” –, Historia muistaa, milloin se lähti ja palasi, ja kahdeksan viikon jälkeen ”Avoimet asiat” muistuttaa siitä.',
    },
    ko: {
      title: '지금 우리 게임은 누가 가지고 있나요?',
      body: '게임 페이지의 „…“ 메뉴에 이제 „빌려주기“가 있어요. 라운드의 사람을 고르거나 이름을 입력하세요. 빌려준 게임은 더 이상 뽑히지 않아요 – 뽑을 때 „빌려준 게임도 포함“을 켜지 않는 한요. 기록에 언제 나가고 돌아왔는지 남고, 8주가 지나면 „남은 일“이 알려 줘요.',
    },
  },
  /*
   * #1773, the purchase price. A capability that did not exist: nothing in the
   * app could say what a game had cost, let alone per session.
   */
  {
    revision: '2026-11-09',
    kind: 'new',
    de: {
      title: 'Was hat jede Session gekostet?',
      body: 'Tragt auf dem Spielepass ein, was ihr für ein Spiel bezahlt habt. Ab der ersten Session steht dort, was jede Session damit bisher gekostet hat – und in den Pokalen zeigt „Bester Kauf“ das Spiel mit dem günstigsten Preis pro Session, sobald es mindestens dreimal auf dem Tisch lag.',
    },
    en: {
      title: 'What has each session cost?',
      body: 'Enter what you paid for a game on its game pass. From the first session on it shows what each session with it has cost so far – and in Trophies, “Best buy” names the game with the lowest price per session once it has been played at least three times.',
    },
    es: {
      title: '¿Cuánto ha costado cada sesión?',
      body: 'Anota en la ficha del juego lo que pagasteis por él. Desde la primera sesión verás lo que ha costado cada sesión hasta ahora, y en Trofeos «Mejor compra» muestra el juego con el precio por sesión más bajo en cuanto se haya jugado al menos tres veces.',
    },
    fr: {
      title: 'Combien a coûté chaque session ?',
      body: 'Indiquez sur la fiche du jeu ce que vous l’avez payé. Dès la première session, elle affiche ce que chaque session vous a coûté jusqu’ici – et dans les Trophées, « Meilleur achat » montre le jeu au prix par session le plus bas dès qu’il a été joué au moins trois fois.',
    },
    it: {
      title: 'Quanto è costata ogni sessione?',
      body: 'Inserisci nella scheda del gioco quanto l’avete pagato. Dalla prima sessione vedrai quanto è costata finora ogni sessione, e nei Trofei «Miglior acquisto» indica il gioco con il prezzo per sessione più basso, appena è stato giocato almeno tre volte.',
    },
    nl: {
      title: 'Wat kostte elke sessie?',
      body: 'Vul op de spelpas in wat jullie voor een spel betaald hebben. Vanaf de eerste sessie zie je wat elke sessie ermee tot nu toe gekost heeft – en bij de Trofeeën toont „Beste aankoop” het spel met de laagste prijs per sessie, zodra het minstens drie keer op tafel lag.',
    },
    pt: {
      title: 'Quanto custou cada sessão?',
      body: 'Regista na ficha do jogo quanto pagaram por ele. A partir da primeira sessão verás quanto custou cada sessão até agora – e nos Troféus «Melhor compra» mostra o jogo com o preço por sessão mais baixo, assim que tenha sido jogado pelo menos três vezes.',
    },
    fi: {
      title: 'Paljonko kukin sessio maksoi?',
      body: 'Kirjaa pelin passiin, paljonko maksoitte pelistä. Ensimmäisestä sessiosta lähtien näet, paljonko kukin sessio on tähän mennessä maksanut – ja Palkinnoissa ”Paras ostos” näyttää pelin, jonka hinta per sessio on alhaisin, kun sitä on pelattu vähintään kolme kertaa.',
    },
    ko: {
      title: '세션마다 얼마가 들었을까요?',
      body: '게임 패스에 게임을 얼마에 샀는지 입력하세요. 첫 세션부터 지금까지 세션마다 얼마가 들었는지 보여 주고, 트로피의 „최고의 구매”는 세 번 이상 플레이한 게임 중 세션당 가격이 가장 낮은 게임을 알려 줍니다.',
    },
  },
  /*
   * #1758, the Myludo shelf import. A capability that did not exist: a
   * collection kept in Myludo could only reach the Regal one game at a time.
   */
  {
    revision: '2026-11-03',
    kind: 'new',
    de: {
      title: 'Eure Ludothek aus Myludo übernehmen',
      body: 'Führt ihr eure Spiele in Myludo? Exportiert die Ludothek dort als JSON und wählt die Datei unter „Spiel hinzufügen“ → „Aus Myludo importieren“. Jedes Spiel wird auf BoardGameGeek gesucht, ihr prüft die Treffer, und Erweiterungen landen bei ihrem Grundspiel. Die Datei bleibt auf eurem Gerät.',
    },
    en: {
      title: 'Bring your collection over from Myludo',
      body: 'Keep your games in Myludo? Export your collection there as JSON and choose the file under “Add game” → “Import from Myludo”. Each game is looked up on BoardGameGeek, you check the matches, and expansions join their base game. The file stays on your device.',
    },
    es: {
      title: 'Trae tu ludoteca desde Myludo',
      body: '¿Llevas tus juegos en Myludo? Exporta allí tu ludoteca como JSON y elige el archivo en «Añadir un juego» → «Importar desde Myludo». Cada juego se busca en BoardGameGeek, revisas las coincidencias y las expansiones van con su juego base. El archivo se queda en tu dispositivo.',
    },
    fr: {
      title: 'Reprenez votre ludothèque depuis Myludo',
      body: 'Vous suivez vos jeux dans Myludo ? Exportez-y votre ludothèque en JSON et choisissez le fichier sous « Ajouter un jeu » → « Importer depuis Myludo ». Chaque jeu est recherché sur BoardGameGeek, vous vérifiez les correspondances, et les extensions rejoignent leur jeu de base. Le fichier reste sur votre appareil.',
    },
    it: {
      title: 'Porta la tua ludoteca da Myludo',
      body: 'Tieni i tuoi giochi su Myludo? Esporta lì la ludoteca in JSON e scegli il file in «Aggiungi un gioco» → «Importa da Myludo». Ogni gioco viene cercato su BoardGameGeek, controlli le corrispondenze e le espansioni finiscono con il loro gioco base. Il file resta sul tuo dispositivo.',
    },
    nl: {
      title: 'Haal je collectie over uit Myludo',
      body: 'Houd je je spellen bij in Myludo? Exporteer daar je collectie als JSON en kies het bestand onder „Spel toevoegen” → „Importeren uit Myludo”. Elk spel wordt op BoardGameGeek gezocht, jij controleert de treffers en uitbreidingen komen bij hun basisspel. Het bestand blijft op je apparaat.',
    },
    pt: {
      title: 'Traz a tua coleção do Myludo',
      body: 'Guardas os teus jogos no Myludo? Exporta lá a coleção em JSON e escolhe o ficheiro em «Adicionar jogo» → «Importar do Myludo». Cada jogo é procurado no BoardGameGeek, verificas as correspondências e as expansões ficam com o jogo base. O ficheiro fica no teu dispositivo.',
    },
    fi: {
      title: 'Tuo kokoelmasi Myludosta',
      body: 'Pidätkö pelisi Myludossa? Vie kokoelma sieltä JSON-muodossa ja valitse tiedosto kohdasta ”Lisää peli” → ”Tuo Myludosta”. Jokainen peli haetaan BoardGameGeekistä, sinä tarkistat osumat, ja laajennukset liitetään peruspeliinsä. Tiedosto pysyy laitteellasi.',
    },
    ko: {
      title: 'Myludo 컬렉션 가져오기',
      body: 'Myludo에서 게임을 관리하나요? 그곳에서 컬렉션을 JSON으로 내보낸 뒤 „게임 추가” → „Myludo에서 가져오기”에서 파일을 선택하세요. 각 게임을 BoardGameGeek에서 찾고, 결과를 직접 확인하며, 확장은 기본 게임에 붙습니다. 파일은 기기에 그대로 남습니다.',
    },
  },
  /*
   * #1726, the share that follows the session. A capability that did not
   * exist: who won and with how many points could not be shared at all, and
   * the ranking before a pick carried no detail beyond one score.
   */
  {
    revision: '2026-10-25',
    kind: 'new',
    de: {
      title: 'Teilen zeigt jetzt, was ihr wissen wollt',
      body: 'Vor der Auswahl teilt „Teilen“ die Rangliste — jetzt mit der Verteilung der Bewertungen zu jedem Spiel. Ist ein Spiel gewählt oder gespielt, geht es nur noch um dieses Spiel: wer gewonnen hat und, wenn ihr gezählt habt, die Punkte aller, mit Teams und Automa. Bei mehreren Tischen bekommt jeder Tisch sein eigenes Ergebnis.',
    },
    en: {
      title: 'Sharing now shows what you want to know',
      body: 'Before a game is picked, “Share” sends the ranking — now with how each game was rated. Once a game is picked or played, it is only about that game: who won and, if you counted, everyone’s points, teams and automa included. With several tables, each table gets its own result.',
    },
    es: {
      title: 'Compartir muestra ahora lo que queréis saber',
      body: 'Antes de elegir, «Compartir» envía la clasificación, ahora con cómo se valoró cada juego. Una vez elegido o jugado un juego, todo trata solo de ese juego: quién ganó y, si contasteis, los puntos de todos, con equipos y automa. Con varias mesas, cada mesa tiene su propio resultado.',
    },
    fr: {
      title: 'Partager montre désormais ce que vous voulez savoir',
      body: 'Avant le choix, « Partager » envoie le classement, désormais avec la répartition des notes de chaque jeu. Une fois un jeu choisi ou joué, il n’est plus question que de lui : qui a gagné et, si vous avez compté, les points de chacun, équipes et automa compris. Avec plusieurs tables, chaque table a son propre résultat.',
    },
    it: {
      title: 'Condividere ora mostra quello che volete sapere',
      body: 'Prima della scelta, «Condividi» invia la classifica, ora con come è stato valutato ogni gioco. Una volta scelto o giocato un gioco, si parla solo di quello: chi ha vinto e, se avete contato, i punti di tutti, squadre e automa compresi. Con più tavoli, ogni tavolo ha il suo risultato.',
    },
    nl: {
      title: 'Delen laat nu zien wat jullie willen weten',
      body: 'Vóór de keuze deelt ‘Delen’ de ranglijst — nu met hoe elk spel beoordeeld is. Is er een spel gekozen of gespeeld, dan gaat het alleen nog om dat spel: wie er gewonnen heeft en, als jullie geteld hebben, ieders punten, met teams en automa. Bij meerdere tafels krijgt elke tafel een eigen uitslag.',
    },
    pt: {
      title: 'Compartilhar agora mostra o que vocês querem saber',
      body: 'Antes da escolha, «Compartilhar» envia a classificação, agora com a forma como cada jogo foi avaliado. Depois de um jogo ser escolhido ou jogado, trata-se apenas desse jogo: quem ganhou e, se contaram, os pontos de todos, com equipas e automa. Com várias mesas, cada mesa tem o seu próprio resultado.',
    },
    fi: {
      title: 'Jakaminen näyttää nyt sen, mitä haluatte tietää',
      body: 'Ennen valintaa ”Jaa” lähettää sijoitukset, nyt myös sen, miten kutakin peliä arvioitiin. Kun peli on valittu tai pelattu, kyse on vain siitä pelistä: kuka voitti ja, jos laskitte, kaikkien pisteet joukkueineen ja automaatteineen. Kun pöytiä on useita, jokainen pöytä saa oman tuloksensa.',
    },
    ko: {
      title: '이제 공유하면 궁금한 내용이 담깁니다',
      body: '게임을 고르기 전에는 ‘공유’가 순위를 보내며, 이제 게임마다 평가가 어떻게 나뉘었는지도 함께 보여 줍니다. 게임을 고르거나 플레이한 뒤에는 그 게임만 다룹니다. 누가 이겼는지, 점수를 셌다면 팀과 오토마를 포함한 모두의 점수가 담깁니다. 테이블이 여러 개라면 테이블마다 결과가 따로 나옵니다.',
    },
  },
  /*
   * #1706 + #1721, the Spielwirbel-Score rework: a softer veto on the curve and
   * evenings instead of votes as the shelf's unit, shipped together so users get
   * one explanation. Not a new capability, so by the bar in the header it would
   * get no entry — but every score already on the Regal, in the Pokale and the
   * Chronik moved overnight, for every round, and an unexplained change to a
   * number people have already seen reads as a bug (operator, 2026-10-23). No
   * numbers in the text: voters never see any (#1530), and the score's ⓘ sheet
   * describes the principle the same way.
   */
  {
    revision: '2026-10-24',
    kind: 'improved',
    de: {
      title: 'Der Spielwirbel-Score rechnet jetzt fairer',
      body: 'Zwei Dinge haben sich geändert. Ein einzelnes „gar nicht“ zählt weniger schwer als bisher, „eher nicht“ dafür mehr — so kippt eine Stimme kein Spiel mehr, das alle anderen gern spielen würden. Und der Score zählt jetzt Sessions statt einzelner Stimmen: Jede Session, in der ihr ein Spiel bewertet habt, zählt einmal, egal wie viele dabei waren, und jedes Mal, wenn ihr ein Spiel ausgewählt habt, zählt mit. Das gilt auch rückwirkend für alles, was ihr schon gespielt habt — deshalb haben sich Scores im Regal, in den Pokalen und in der Chronik verschoben. Aussortier-Vorschläge kommen dadurch seltener.',
    },
    en: {
      title: 'The Spielwirbel score is fairer now',
      body: 'Two things changed. A single “not at all” counts for less than before, and “not really” for more — so one vote no longer sinks a game everyone else would happily play. And the score now counts sessions instead of individual votes: every session in which you rated a game counts once, however many people were there, and every time you picked a game counts too. This applies to everything you have already played — which is why scores on the Shelf, in Trophies and in History have moved. Suggestions to retire a game come up less often as a result.',
    },
    es: {
      title: 'La Puntuación Spielwirbel ahora es más justa',
      body: 'Han cambiado dos cosas. Un solo «nada» pesa menos que antes y «más bien no», más: así un voto ya no hunde un juego al que todos los demás jugarían con gusto. Y la puntuación cuenta ahora sesiones en lugar de votos sueltos: cada sesión en la que valorasteis un juego cuenta una vez, da igual cuántos fuerais, y cada vez que elegisteis un juego también cuenta. Esto vale también para todo lo que ya habéis jugado, por eso las puntuaciones de la Estantería, los Trofeos y el Historial han cambiado. Las propuestas de retirar un juego aparecen con menos frecuencia.',
    },
    fr: {
      title: 'Le Score Spielwirbel est plus juste',
      body: 'Deux choses ont changé. Un seul « pas du tout » compte moins qu’avant, « plutôt pas » davantage : une voix ne fait plus couler un jeu auquel tous les autres joueraient volontiers. Et le score compte désormais des sessions plutôt que des voix isolées : chaque session où vous avez noté un jeu compte une fois, quel que soit le nombre de personnes, et chaque fois que vous avez choisi un jeu compte aussi. Cela vaut aussi pour tout ce que vous avez déjà joué — c’est pourquoi les scores de l’Étagère, des Trophées et de l’Historique ont bougé. Les propositions de retirer un jeu apparaissent moins souvent.',
    },
    it: {
      title: 'Il Punteggio Spielwirbel ora è più equo',
      body: 'Sono cambiate due cose. Un solo «per niente» conta meno di prima, «non molto» di più: così un voto non affossa più un gioco a cui tutti gli altri giocherebbero volentieri. E il punteggio ora conta le sessioni invece dei singoli voti: ogni sessione in cui avete valutato un gioco conta una volta, comunque foste in tanti, e ogni volta che avete scelto un gioco conta anche quella. Vale anche per tutto ciò che avete già giocato: per questo i punteggi nello Scaffale, nei Trofei e nella Cronologia sono cambiati. Le proposte di ritirare un gioco compaiono meno spesso.',
    },
    nl: {
      title: 'De Spielwirbel-score rekent nu eerlijker',
      body: 'Er zijn twee dingen veranderd. Eén enkel ‘helemaal niet’ telt minder zwaar dan voorheen, ‘liever niet’ juist zwaarder — zo laat één stem een spel waar alle anderen graag aan zouden beginnen niet meer zinken. En de score telt nu sessies in plaats van losse stemmen: elke sessie waarin jullie een spel beoordeelden telt één keer, hoeveel mensen er ook waren, en elke keer dat jullie een spel kozen telt ook mee. Dit geldt ook voor alles wat jullie al gespeeld hebben — daarom zijn de scores in de Kast, bij de Trofeeën en in de Geschiedenis verschoven. Voorstellen om een spel opzij te leggen komen daardoor minder vaak.',
    },
    pt: {
      title: 'A Pontuação Spielwirbel está mais justa',
      body: 'Mudaram duas coisas. Um único «nenhuma» conta menos do que antes e «pouca» conta mais: assim um voto já não afunda um jogo que todos os outros jogariam com gosto. E a pontuação conta agora sessões em vez de votos isolados: cada sessão em que avaliaram um jogo conta uma vez, seja quantas pessoas forem, e cada vez que escolheram um jogo também conta. Isto aplica-se também a tudo o que já jogaram — por isso as pontuações na Estante, nos Troféus e no Histórico mudaram. As sugestões para aposentar um jogo aparecem com menos frequência.',
    },
    fi: {
      title: 'Spielwirbel-pisteet ovat nyt reilummat',
      body: 'Kaksi asiaa muuttui. Yksittäinen ”en lainkaan” painaa vähemmän kuin ennen ja ”en oikein” enemmän, joten yksi ääni ei enää upota peliä, jota kaikki muut pelaisivat mielellään. Lisäksi pisteet laskevat nyt sessioita yksittäisten äänten sijaan: jokainen sessio, jossa arvioitte pelin, lasketaan kerran riippumatta siitä, montako teitä oli, ja jokainen kerta, kun valitsitte pelin, lasketaan myös. Muutos koskee myös kaikkea, mitä olette jo pelanneet, joten Hyllyn, Palkintojen ja Historian pisteet ovat muuttuneet. Ehdotuksia pelin karsimisesta tulee siksi harvemmin.',
    },
    ko: {
      title: 'Spielwirbel 점수가 더 공정해졌습니다',
      body: '두 가지가 바뀌었습니다. ‘전혀’ 하나는 이전보다 덜, ‘별로’는 더 무겁게 반영되어, 이제 한 표만으로 다른 모두가 기꺼이 할 게임이 밀려나지 않습니다. 또한 점수는 이제 개별 표가 아니라 세션을 셉니다. 게임을 평가한 세션은 몇 명이 있었든 한 번씩 반영되고, 게임을 고른 횟수도 함께 반영됩니다. 이미 플레이한 모든 기록에도 적용되므로 선반, 트로피, 기록의 점수가 바뀌었습니다. 그 결과 게임을 정리하자는 제안도 덜 자주 나타납니다.',
    },
  },
  /*
   * #1702, the round export. A capability that did not exist: a group could not
   * take its own history out of the app without writing to the operator.
   */
  {
    revision: '2026-10-20',
    kind: 'new',
    de: {
      title: 'Eure Daten zum Mitnehmen',
      body: 'In den Einstellungen einer Runde lädt „Daten exportieren“ jetzt alles als ZIP herunter: Spiele, Sessions, Bewertungen, Punkte, Mitspielende und Tags als Tabellen für Excel & Co., dazu die ganze Runde als JSON. Das geht für alle mit Zugriff auf die Runde.',
    },
    en: {
      title: 'Take your data with you',
      body: 'In a round’s settings, “Export data” now downloads everything as a zip: games, sessions, ratings, points, members and tags as spreadsheet tables, plus the whole round as JSON. Anyone with access to the round can do it.',
    },
    es: {
      title: 'Llevaos vuestros datos',
      body: 'En los ajustes de un grupo, «Exportar datos» descarga ahora todo en un zip: juegos, sesiones, valoraciones, puntos, participantes y etiquetas como tablas para hojas de cálculo, más el grupo entero en JSON. Puede hacerlo cualquiera con acceso al grupo.',
    },
    fr: {
      title: 'Vos données, à emporter',
      body: 'Dans les réglages d’un groupe, « Exporter les données » télécharge désormais tout dans un zip : jeux, sessions, notes, points, participants et tags sous forme de tableaux pour tableur, plus le groupe entier en JSON. Toute personne ayant accès au groupe peut le faire.',
    },
    it: {
      title: 'I vostri dati, da portare via',
      body: 'Nelle impostazioni di un gruppo, «Esporta i dati» ora scarica tutto in uno zip: giochi, sessioni, valutazioni, punti, partecipanti e tag come tabelle per fogli di calcolo, più l’intero gruppo in JSON. Può farlo chiunque abbia accesso al gruppo.',
    },
    nl: {
      title: 'Jullie gegevens om mee te nemen',
      body: 'In de instellingen van een groep downloadt ‘Gegevens exporteren’ nu alles als zip: spellen, sessies, beoordelingen, punten, spelers en tags als tabellen voor spreadsheets, plus de hele groep als JSON. Iedereen met toegang tot de groep kan dat.',
    },
    pt: {
      title: 'Seus dados, para levar',
      body: 'Nas configurações de um grupo, “Exportar dados” agora baixa tudo em um zip: jogos, sessões, avaliações, pontos, participantes e tags como tabelas para planilhas, mais o grupo inteiro em JSON. Qualquer pessoa com acesso ao grupo pode fazer isso.',
    },
    fi: {
      title: 'Tiedot mukaan',
      body: 'Porukan asetuksissa ”Vie tiedot” lataa nyt kaiken zip-tiedostona: pelit, sessiot, arviot, pisteet, pelaajat ja tagit taulukoina taulukkolaskentaan sekä koko porukan JSON-muodossa. Sen voi tehdä kuka tahansa, jolla on pääsy porukkaan.',
    },
    ko: {
      title: '데이터를 직접 가져가세요',
      body: '모임 설정의 “데이터 내보내기”로 이제 모든 것을 ZIP으로 내려받을 수 있어요. 게임, 세션, 평가, 점수, 참가자, 태그가 스프레드시트용 표로, 모임 전체는 JSON으로 들어 있어요. 모임에 접근할 수 있는 사람이라면 누구나 할 수 있어요.',
    },
  },
  /*
   * #1681 + #1682, guest games. A capability that did not exist: a game the
   * group does not own could not be played or recorded at all. #1681 shipped
   * the guest's „Spiel mitbringen" without an entry, so this one says both ways
   * in, and that the shelf stays untouched.
   */
  {
    revision: '2026-10-19',
    kind: 'new',
    de: {
      title: 'Gastspiele',
      body: 'Ein Spiel, das ihr nicht habt, könnt ihr jetzt trotzdem spielen: Gäste bringen beim Wirbeln eigene Spiele mit, und „Jetzt spielen“ auf dem Start-Tab startet eine Session für ein beliebiges Spiel. Es zählt als Gastspiel – in der Chronik und den Ergebnissen, nicht im Regal. Gefällt es euch, wandert es mit einem Tipp ins Regal oder auf die Wunschliste.',
    },
    en: {
      title: 'Guest games',
      body: 'You can now play a game you don’t own: guests bring their own games when you whirl, and “Play now” on the Start tab starts a session for any game. It counts as a guest game – in the Chronik and the results, not on the shelf. If you like it, one tap moves it onto the shelf or the wish list.',
    },
    es: {
      title: 'Juegos invitados',
      body: 'Ahora podéis jugar a un juego que no tenéis: los invitados traen sus propios juegos al sortear, y «Jugar ya» en la pestaña de inicio empieza una sesión con cualquier juego. Cuenta como juego invitado: en la crónica y en los resultados, no en la estantería. Si os gusta, con un toque pasa a la estantería o a la lista de deseos.',
    },
    fr: {
      title: 'Jeux d’invités',
      body: 'Vous pouvez désormais jouer à un jeu que vous n’avez pas : les invités apportent leurs propres jeux au tirage, et « Jouer maintenant » dans l’onglet d’accueil lance une session pour n’importe quel jeu. Il compte comme jeu d’invité – dans la chronique et les résultats, pas sur l’étagère. S’il vous plaît, un geste le range sur l’étagère ou dans la liste d’envies.',
    },
    it: {
      title: 'Giochi degli ospiti',
      body: 'Ora potete giocare a un gioco che non avete: gli ospiti portano i propri giochi all’estrazione, e «Gioca subito» nella scheda iniziale avvia una sessione per qualsiasi gioco. Conta come gioco dell’ospite: nella cronaca e nei risultati, non sullo scaffale. Se vi piace, con un tocco va sullo scaffale o nella lista dei desideri.',
    },
    nl: {
      title: 'Gastspellen',
      body: 'Jullie kunnen nu een spel spelen dat jullie niet hebben: gasten nemen bij het loten hun eigen spellen mee, en ‘Nu spelen’ op het starttabblad start een sessie voor elk spel. Het telt als gastspel – in de kroniek en de uitslagen, niet in de kast. Bevalt het, dan gaat het met één tik naar de kast of de verlanglijst.',
    },
    pt: {
      title: 'Jogos de convidados',
      body: 'Agora vocês podem jogar um jogo que não têm: convidados trazem os próprios jogos no sorteio, e “Jogar agora” na aba inicial começa uma sessão com qualquer jogo. Ele conta como jogo de convidado – na crônica e nos resultados, não na estante. Se gostarem, um toque o leva para a estante ou para a lista de desejos.',
    },
    fi: {
      title: 'Vieraiden pelit',
      body: 'Nyt voitte pelata peliä, jota teillä ei ole: vieraat tuovat omia pelejään arvontaan, ja aloitusvälilehden ”Pelaa heti” aloittaa session mistä tahansa pelistä. Se lasketaan vieraan peliksi – kronikkaan ja tuloksiin, ei hyllyyn. Jos se miellyttää, yksi napautus siirtää sen hyllyyn tai toivelistalle.',
    },
    ko: {
      title: '손님 게임',
      body: '이제 가지고 있지 않은 게임도 플레이할 수 있어요. 손님이 추첨할 때 자기 게임을 가져올 수 있고, 시작 탭의 ‘바로 플레이’로 어떤 게임이든 세션을 시작할 수 있어요. 손님 게임으로 표시되어 기록과 결과에는 남지만 선반에는 올라가지 않아요. 마음에 들면 한 번 탭으로 선반이나 위시리스트로 옮길 수 있어요.',
    },
  },
  /*
   * #1665, „Partien importieren". A capability that did not exist: a group
   * switching from BG Stats or BGG had to start from zero. Says where it is,
   * which two sources, and that the user stays in control of what comes along.
   */
  {
    revision: '2026-10-18',
    kind: 'new',
    de: {
      title: 'Partien importieren',
      body: 'In der Chronik einer Runde holt „Partien importieren“ eure bisherigen Partien herein: aus einer Exportdatei von BG Stats oder aus euren auf BoardGameGeek eingetragenen Partien. Ihr wählt, was mitkommt, und ordnet jede Person einmal zu. Jede Partie wird zu einer gespielten Session an ihrem Datum, mit Gewinnern und Punkten.',
    },
    en: {
      title: 'Import plays',
      body: 'In a round’s Chronik, “Import plays” brings in your past plays: from a BG Stats export file or from the plays you logged on BoardGameGeek. You choose what comes along and match each person once. Each play becomes a finished session on its date, with winners and points.',
    },
    es: {
      title: 'Importar partidas',
      body: 'En la crónica de una ronda, «Importar partidas» trae vuestras partidas anteriores: desde un archivo exportado de BG Stats o desde las partidas registradas en BoardGameGeek. Elegís qué se trae y asignáis cada persona una vez. Cada partida se convierte en una sesión jugada en su fecha, con ganadores y puntos.',
    },
    fr: {
      title: 'Importer des parties',
      body: 'Dans la chronique d’un groupe, « Importer des parties » fait entrer vos parties passées : depuis un fichier d’export BG Stats ou depuis les parties enregistrées sur BoardGameGeek. Vous choisissez ce qui vient et associez chaque personne une seule fois. Chaque partie devient une session jouée à sa date, avec gagnants et points.',
    },
    it: {
      title: 'Importa partite',
      body: 'Nella cronaca di un gruppo, «Importa partite» porta dentro le vostre partite passate: da un file esportato da BG Stats o dalle partite registrate su BoardGameGeek. Scegliete cosa portare e abbinate ogni persona una volta. Ogni partita diventa una sessione giocata nella sua data, con vincitori e punti.',
    },
    nl: {
      title: 'Partijen importeren',
      body: 'In de kroniek van een groep haalt ‘Partijen importeren’ jullie eerdere partijen binnen: uit een exportbestand van BG Stats of uit de partijen die op BoardGameGeek zijn vastgelegd. Jullie kiezen wat mee komt en koppelen elke persoon één keer. Elke partij wordt een gespeelde sessie op haar datum, met winnaars en punten.',
    },
    pt: {
      title: 'Importar partidas',
      body: 'Na crônica de um grupo, “Importar partidas” traz suas partidas anteriores: de um arquivo exportado do BG Stats ou das partidas registradas no BoardGameGeek. Vocês escolhem o que vem junto e associam cada pessoa uma vez. Cada partida vira uma sessão jogada na sua data, com vencedores e pontos.',
    },
    fi: {
      title: 'Tuo pelikerrat',
      body: 'Porukan kronikassa ”Tuo pelikerrat” tuo aiemmat pelikertanne: BG Statsin vientitiedostosta tai BoardGameGeekiin kirjatuista pelikerroista. Valitsette, mitä tuodaan, ja yhdistätte jokaisen henkilön kerran. Jokaisesta pelikerrasta tulee pelattu sessio omalle päivälleen voittajineen ja pisteineen.',
    },
    ko: {
      title: '플레이 기록 가져오기',
      body: '모임의 기록에서 ‘플레이 기록 가져오기’로 지난 플레이를 가져올 수 있어요. BG Stats에서 내보낸 파일이나 BoardGameGeek에 기록한 플레이에서 가져와요. 가져올 것을 고르고 사람마다 한 번씩 연결하면, 각 플레이가 해당 날짜의 완료된 세션이 되고 승자와 점수도 함께 남아요.',
    },
  },
  /*
   * #1646, „Einfacher Modus". A capability that did not exist: a group that
   * only wants the draw had no way to make the app quieter. Says where it is,
   * that each option stands alone, and — the reassurance that matters — that
   * nothing stops being recorded. Dated a day ahead of #1630's entry, which
   * shipped the same day: an equal revision would not re-light the dot for an
   * account that had already read that one.
   */
  {
    revision: '2026-10-13',
    kind: 'new',
    de: {
      title: 'Einfacher Modus',
      body: 'Unter Konto kannst du jetzt einzeln ausblenden, was du nicht brauchst: Pokale und Abzeichen, Statistik-Karten, Spielvorschläge, den Rückblick, Bewertungsdetails und mehr. Oder alles auf einmal, dann bleiben Auslosen, Abstimmen und Ergebnis. Deine Runden zeichnen weiter alles auf, und die anderen sehen alles wie bisher. Ausblenden betrifft nur dich.',
    },
    en: {
      title: 'Simple mode',
      body: 'Under Account you can now hide what you don’t need, one option at a time: trophies and badges, stats cards, game suggestions, the recap, rating details and more. Or everything at once, which leaves drawing, voting and the result. Your rounds keep recording everything, and everyone else sees it all as before. Hiding only affects you.',
    },
    es: {
      title: 'Modo sencillo',
      body: 'En Cuenta ya puedes ocultar, una a una, las partes que no necesitas: trofeos e insignias, tarjetas de estadísticas, sugerencias de juegos, el resumen, los detalles de valoración y más. O todo a la vez, y quedan sortear, votar y el resultado. Tus rondas siguen registrándolo todo y los demás lo ven todo como antes. Ocultar solo te afecta a ti.',
    },
    fr: {
      title: 'Mode simple',
      body: 'Dans Compte, tu peux maintenant masquer, option par option, ce dont tu n’as pas besoin : trophées et badges, cartes de statistiques, suggestions de jeux, le bilan, le détail des notes et plus. Ou tout d’un coup : il reste le tirage, le vote et le résultat. Tes rondes continuent de tout enregistrer, et les autres voient tout comme avant. Masquer ne concerne que toi.',
    },
    it: {
      title: 'Modalità semplice',
      body: 'In Account ora puoi nascondere, una voce alla volta, ciò che non ti serve: trofei e distintivi, schede statistiche, suggerimenti di gioco, il riepilogo, i dettagli dei voti e altro. Oppure tutto insieme: restano estrazione, voto e risultato. I tuoi gruppi continuano a registrare tutto e gli altri vedono tutto come prima. Nascondere riguarda solo te.',
    },
    nl: {
      title: 'Eenvoudige modus',
      body: 'Onder Account kun je nu per onderdeel verbergen wat je niet nodig hebt: trofeeën en badges, statistiekkaarten, spelsuggesties, de terugblik, beoordelingsdetails en meer. Of alles tegelijk, dan blijven loten, stemmen en de uitslag over. Je groepen blijven alles vastleggen en de anderen zien alles zoals altijd. Verbergen geldt alleen voor jou.',
    },
    pt: {
      title: 'Modo simples',
      body: 'Em Conta você agora pode ocultar, uma opção por vez, o que não precisa: troféus e insígnias, cartões de estatísticas, sugestões de jogos, a retrospectiva, os detalhes das avaliações e mais. Ou tudo de uma vez, e ficam o sorteio, a votação e o resultado. Seus grupos continuam registrando tudo e os outros veem tudo como antes. Ocultar só afeta você.',
    },
    fi: {
      title: 'Yksinkertainen tila',
      body: 'Tili-kohdassa voit nyt piilottaa yksi kerrallaan sen, mitä et tarvitse: palkinnot ja merkit, tilastokortit, peliehdotukset, yhteenvedon, arvioiden tiedot ja muuta. Tai kaiken kerralla, jolloin jäljelle jäävät arvonta, äänestys ja tulos. Porukkasi tallentavat edelleen kaiken, ja muut näkevät kaiken kuten ennenkin. Piilottaminen koskee vain sinua.',
    },
    ko: {
      title: '간단 모드',
      body: '이제 계정에서 필요 없는 부분을 하나씩 숨길 수 있어요. 트로피와 배지, 통계 카드, 게임 추천, 요약, 평가 세부 정보 등이에요. 한 번에 모두 숨기면 뽑기, 투표, 결과만 남아요. 모임은 계속 모든 것을 기록하고, 다른 사람에게는 모든 게 예전처럼 보여요. 숨기기는 나에게만 적용돼요.',
    },
  },
  /*
   * #1630, points and records. A capability that did not exist: a session
   * recorded who won and nothing per player, so beating your own best lived on
   * paper. Says where to enter them, the record mark, where the round's record
   * is, and that the winner is still tapped separately.
   */
  {
    revision: '2026-10-12',
    kind: 'new',
    de: {
      title: 'Punkte und Rekorde',
      body: 'Auf der Ergebnisseite einer gespielten Session gibt es jetzt „Punkte eintragen“: die Punktzahl jeder Person, bei Teams eine pro Team, auch negativ. Wer seinen bisherigen Bestwert in diesem Spiel schlägt, bekommt „Neuer Rekord“, und die Seite des Spiels zeigt den Rekord eurer Runde. Gewinnt bei einem Spiel die niedrigste Punktzahl, stellst du das dort um. Wer gewonnen hat, tippt ihr weiter wie bisher an.',
    },
    en: {
      title: 'Points and records',
      body: 'A played session’s results page now has “Enter points”: each player’s score, one per team when you played in teams, negatives included. Beat your own best in that game and you get a “New record”, and the game’s page shows your round’s record. If the lowest score wins in a game, switch that on its page. Who won is still tapped in as before.',
    },
    es: {
      title: 'Puntos y récords',
      body: 'La página de resultados de una sesión jugada tiene ahora «Anotar puntos»: la puntuación de cada persona, una por equipo si jugasteis en equipos, también en negativo. Si superas tu mejor marca en ese juego, aparece «Nuevo récord», y la página del juego muestra el récord de vuestro grupo. Si en un juego gana la puntuación más baja, cámbialo en su página. Quién ganó se sigue marcando como antes.',
    },
    fr: {
      title: 'Points et records',
      body: 'La page de résultats d’une session jouée propose désormais « Saisir les points » : le score de chaque personne, un par équipe si vous avez joué en équipes, négatifs compris. Battez votre meilleur score à ce jeu et vous obtenez « Nouveau record », et la page du jeu affiche le record de votre groupe. Si le score le plus bas gagne à un jeu, changez-le sur sa page. Qui a gagné se coche toujours comme avant.',
    },
    it: {
      title: 'Punti e record',
      body: 'La pagina dei risultati di una sessione giocata ha ora «Inserisci i punti»: il punteggio di ogni persona, uno per squadra se avete giocato a squadre, anche negativo. Se batti il tuo record in quel gioco compare «Nuovo record», e la pagina del gioco mostra il record del vostro gruppo. Se in un gioco vince il punteggio più basso, cambialo nella sua pagina. Chi ha vinto si segna come prima.',
    },
    nl: {
      title: 'Punten en records',
      body: 'De resultatenpagina van een gespeelde sessie heeft nu “Punten invullen”: de score van ieder, één per team als jullie in teams speelden, ook negatief. Versla je je eigen beste score in dat spel, dan zie je “Nieuw record”, en de pagina van het spel toont het record van jullie groep. Wint bij een spel de laagste score, zet dat dan om op de pagina van het spel. Wie won tik je aan zoals altijd.',
    },
    pt: {
      title: 'Pontos e recordes',
      body: 'A página de resultados de uma sessão jogada agora tem “Registrar pontos”: a pontuação de cada pessoa, uma por equipe se vocês jogaram em equipes, incluindo negativos. Se você bater o seu melhor nesse jogo, aparece “Novo recorde”, e a página do jogo mostra o recorde do seu grupo. Se a menor pontuação vence em um jogo, mude isso na página dele. Quem ganhou continua sendo marcado como antes.',
    },
    fi: {
      title: 'Pisteet ja ennätykset',
      body: 'Pelatun session tulossivulla on nyt ”Kirjaa pisteet”: jokaisen pisteet, tiimeissä pelattaessa yhdet tiimiä kohden, myös negatiiviset. Kun lyöt oman parhaasi siinä pelissä, saat ”Uusi ennätys”, ja pelin sivu näyttää ryhmänne ennätyksen. Jos pelissä voittaa pienin pistemäärä, vaihda se pelin sivulla. Voittaja merkitään kuten ennenkin.',
    },
    ko: {
      title: '점수와 기록',
      body: '플레이한 세션의 결과 페이지에 이제 “점수 입력”이 있어요. 각자의 점수를 입력하고, 팀으로 했다면 팀마다 하나씩, 음수도 돼요. 그 게임에서 자기 최고 점수를 넘기면 “새 기록”이 표시되고, 게임 페이지에서 모임의 기록을 볼 수 있어요. 가장 낮은 점수가 이기는 게임이라면 게임 페이지에서 바꿔 주세요. 승자는 지금처럼 따로 눌러서 정해요.',
    },
  },
  /*
   * #1616, logging a past session. A capability that did not exist: every
   * session was dated „now", so a group that found the app midway could not
   * get its earlier evenings into the Chronik. Says where both entry points
   * are and that a date can be corrected afterwards.
   */
  {
    revision: '2026-10-11',
    kind: 'new',
    de: {
      title: 'Sessions nachtragen',
      body: 'Ihr habt schon gespielt, bevor ihr Spielwirbel genutzt habt, oder vergessen, eine Session einzutragen? In der Chronik gibt es jetzt „Session nachtragen“: Spiel wählen, Tag wählen, wer dabei war und wer gewonnen hat – fertig. Auch „Jetzt spielen“ fragt jetzt „Wann?“. Und stimmt das Datum einer gespielten Session nicht, änderst du es auf ihrer Ergebnisseite. Chronik, Rückblick und Abzeichen richten sich nach dem Tag, an dem ihr gespielt habt.',
    },
    en: {
      title: 'Log past sessions',
      body: 'Played before you started using Spielwirbel, or forgot to enter a session? The history now has “Log a past session”: pick the game, the day, who was there and who won – done. “Play now” also asks “When?” now. And if a played session has the wrong date, change it on its results page. The history, the recaps and the badges follow the day you actually played.',
    },
    es: {
      title: 'Registrar sesiones pasadas',
      body: '¿Jugasteis antes de usar Spielwirbel o se os olvidó apuntar una sesión? En el historial ahora está «Registrar una sesión pasada»: elige el juego, el día, quién estaba y quién ganó, y listo. «Jugar ya» también pregunta ya «¿Cuándo?». Y si una sesión jugada tiene la fecha mal, la cambias en su página de resultados. El historial, los resúmenes y las insignias siguen el día en que jugasteis de verdad.',
    },
    fr: {
      title: 'Ajouter des sessions passées',
      body: 'Vous avez joué avant d’utiliser Spielwirbel, ou oublié d’enregistrer une session ? L’historique propose désormais « Ajouter une session passée » : choisissez le jeu, le jour, qui était là et qui a gagné, c’est tout. « Jouer maintenant » demande aussi « Quand ? ». Et si la date d’une session jouée est fausse, vous la changez sur sa page de résultats. L’historique, les récapitulatifs et les badges suivent le jour où vous avez vraiment joué.',
    },
    it: {
      title: 'Registrare sessioni passate',
      body: 'Avete giocato prima di usare Spielwirbel, o vi siete dimenticati di registrare una sessione? Nella cronologia ora c’è «Registra una sessione passata»: scegli il gioco, il giorno, chi c’era e chi ha vinto, ed è fatta. Anche «Gioca subito» chiede adesso «Quando?». E se una sessione giocata ha la data sbagliata, la cambi nella sua pagina dei risultati. Cronologia, riepiloghi e distintivi seguono il giorno in cui avete giocato davvero.',
    },
    nl: {
      title: 'Eerdere sessies toevoegen',
      body: 'Speelden jullie al voordat jullie Spielwirbel gebruikten, of vergaten jullie een sessie in te voeren? In de geschiedenis staat nu “Eerdere sessie toevoegen”: kies het spel, de dag, wie er was en wie won – klaar. “Nu spelen” vraagt nu ook “Wanneer?”. En klopt de datum van een gespeelde sessie niet, dan wijzig je die op de resultatenpagina. Geschiedenis, overzichten en badges volgen de dag waarop jullie echt speelden.',
    },
    pt: {
      title: 'Registrar sessões passadas',
      body: 'Vocês jogaram antes de usar o Spielwirbel ou esqueceram de registrar uma sessão? No histórico agora tem “Registrar uma sessão passada”: escolha o jogo, o dia, quem estava e quem ganhou – pronto. “Jogar agora” também pergunta “Quando?”. E se uma sessão jogada estiver com a data errada, você muda na página de resultados dela. O histórico, os resumos e as insígnias seguem o dia em que vocês realmente jogaram.',
    },
    fi: {
      title: 'Aiempien sessioiden lisääminen',
      body: 'Pelasitteko jo ennen Spielwirbelin käyttöä, tai unohtuiko session kirjaaminen? Historiassa on nyt ”Lisää aiempi sessio”: valitse peli, päivä, ketkä olivat mukana ja kuka voitti – valmis. Myös ”Pelaa heti” kysyy nyt ”Milloin?”. Ja jos pelatun session päivämäärä on väärä, muutat sen sen tulossivulla. Historia, koosteet ja merkit seuraavat päivää, jona oikeasti pelasitte.',
    },
    ko: {
      title: '지난 세션 추가',
      body: 'Spielwirbel을 쓰기 전에 이미 플레이했거나 세션 기록을 잊으셨나요? 이제 기록 화면에 “지난 세션 추가”가 있어요. 게임, 날짜, 함께한 사람과 승자만 고르면 끝이에요. “바로 플레이”도 이제 “언제?”를 물어요. 플레이한 세션의 날짜가 틀렸다면 결과 페이지에서 바꿀 수 있어요. 기록, 요약, 배지는 실제로 플레이한 날을 따라가요.',
    },
  },
  /*
   * #743, the weekly quiz. A capability that did not exist: the first surface
   * worth opening when no session is planned. Says what is asked, that the
   * answer shows at once, where it lives and when a round starts.
   */
  {
    revision: '2026-10-10',
    kind: 'new',
    de: {
      title: 'Wochenquiz',
      body: 'Jede Woche gibt es jetzt ein Quiz mit neuen Fragen rund um Brettspiele: wie komplex ein Spiel ist, für wie viele Personen, von wem es stammt, wann es erschien und mehr. Ob deine Antwort stimmt, siehst du sofort, und in der Rangliste vergleichst du dich mit deinem Freundeskreis. Du findest das Quiz im Konto-Menü unter „Wochenquiz“ und auf der Startseite; montags kommt eine neue Runde.',
    },
    en: {
      title: 'Weekly quiz',
      body: 'There is now a quiz every week with new questions about board games: how complex a game is, how many players it is for, who designed it, when it came out and more. You see straight away whether your answer is right, and the leaderboard compares you with your friends. Find it in the account menu under “Weekly quiz” and on the home screen; a new round starts every Monday.',
    },
    es: {
      title: 'Quiz semanal',
      body: 'Ahora hay cada semana un quiz con preguntas nuevas sobre juegos de mesa: lo complejo que es un juego, para cuántas personas es, quién lo diseñó, cuándo salió y más. Ves al instante si tu respuesta es correcta, y la clasificación te compara con tus amistades. Lo encontrarás en el menú de la cuenta, en «Quiz semanal», y en la pantalla de inicio; cada lunes empieza una ronda nueva.',
    },
    fr: {
      title: 'Quiz de la semaine',
      body: 'Chaque semaine, un quiz de nouvelles questions sur les jeux de société : la complexité d’un jeu, pour combien de personnes il est, qui l’a conçu, quand il est paru, et plus encore. Vous voyez aussitôt si votre réponse est juste, et le classement vous compare à vos amis. Vous le trouverez dans le menu du compte, sous « Quiz de la semaine », et sur l’écran d’accueil ; une nouvelle manche commence chaque lundi.',
    },
    it: {
      title: 'Quiz settimanale',
      body: 'Ogni settimana c’è ora un quiz con nuove domande sui giochi da tavolo: quanto è complesso un gioco, per quante persone è, chi l’ha ideato, quando è uscito e altro. Vedi subito se la risposta è giusta, e la classifica ti confronta con i tuoi amici. Lo trovi nel menu dell’account, alla voce «Quiz settimanale», e nella schermata iniziale; ogni lunedì inizia un nuovo turno.',
    },
    nl: {
      title: 'Weekquiz',
      body: 'Er is nu elke week een quiz met nieuwe vragen over bordspellen: hoe complex een spel is, voor hoeveel personen, wie het ontwierp, wanneer het verscheen en meer. Je ziet meteen of je antwoord klopt, en de ranglijst vergelijkt je met je vrienden. Je vindt de quiz in het accountmenu onder “Weekquiz” en op het startscherm; elke maandag begint een nieuwe ronde.',
    },
    pt: {
      title: 'Quiz semanal',
      body: 'Agora toda semana tem um quiz com novas perguntas sobre jogos de tabuleiro: a complexidade de um jogo, para quantas pessoas ele é, quem o criou, quando saiu e mais. Você vê na hora se acertou, e a classificação compara você com seus amigos. O quiz fica no menu da conta, em “Quiz semanal”, e na tela inicial; toda segunda-feira começa uma nova rodada.',
    },
    fi: {
      title: 'Viikkovisa',
      body: 'Nyt joka viikko on visa, jossa on uusia kysymyksiä lautapeleistä: kuinka monimutkainen peli on, monelleko pelaajalle, kuka sen suunnitteli, milloin se julkaistiin ja muuta. Näet heti, oliko vastauksesi oikein, ja tulostaulu vertaa sinua ystäviisi. Löydät visan tilivalikosta kohdasta ”Viikkovisa” ja aloitusnäkymästä; uusi kierros alkaa joka maanantai.',
    },
    ko: {
      title: '주간 퀴즈',
      body: '이제 매주 보드게임에 관한 새 질문으로 된 퀴즈가 열려요. 게임의 복잡도, 인원, 디자이너, 출시 연도 등을 묻습니다. 답이 맞았는지 바로 확인할 수 있고, 순위표에서 친구들과 비교할 수 있어요. 계정 메뉴의 “주간 퀴즈”와 홈 화면에서 찾을 수 있으며, 매주 월요일에 새 라운드가 시작돼요.',
    },
  },
  /*
   * #680, price alerts. A capability that did not exist: the price on a wished
   * game was only ever shown, never watched. Says where it lives (under the
   * price, and „Preisalarme" in the account menu), that it belongs to the
   * person rather than the round, and how often it checks.
   */
  {
    revision: '2026-10-09',
    kind: 'new',
    de: {
      title: 'Preisalarme',
      body: 'Unter dem Preis eines Spiels auf der Wunschliste kannst du jetzt einen Preisalarm setzen: Fällt der Preis auf deinen Betrag oder darunter, bekommst du eine Nachricht in dein Postfach. Der Alarm gehört dir, nicht der Runde — er gilt für das Spiel in jeder deiner Runden. Alle Alarme findest du im Konto-Menü unter „Preisalarme"; dort kannst du auch nach einem Spiel suchen, das auf keiner Wunschliste steht. Geprüft wird einmal täglich.',
    },
    en: {
      title: 'Price alerts',
      body: 'Under a wished game’s price you can now set a price alert: when the price drops to your amount or below, you get a message in your inbox. The alert is yours, not the group’s — it covers the game in every group you’re in. All your alerts are in the account menu under “Price alerts”, where you can also search for a game that’s on no wish list. Prices are checked once a day.',
    },
    es: {
      title: 'Alertas de precio',
      body: 'Bajo el precio de un juego de la lista de deseos ya puedes crear una alerta: si el precio baja a tu importe o menos, recibes un mensaje en tu buzón. La alerta es tuya, no del grupo, y vale para el juego en todos tus grupos. Todas tus alertas están en el menú de la cuenta, en «Alertas de precio», donde también puedes buscar un juego que no esté en ninguna lista. Los precios se comprueban una vez al día.',
    },
    fr: {
      title: 'Alertes de prix',
      body: 'Sous le prix d’un jeu de la liste d’envies, tu peux maintenant créer une alerte : si le prix descend à ton montant ou en dessous, tu reçois un message dans ta boîte. L’alerte est à toi, pas au groupe — elle vaut pour le jeu dans tous tes groupes. Toutes tes alertes sont dans le menu du compte, sous « Alertes de prix », où tu peux aussi chercher un jeu qui n’est sur aucune liste. Les prix sont vérifiés une fois par jour.',
    },
    it: {
      title: 'Avvisi di prezzo',
      body: 'Sotto il prezzo di un gioco della lista dei desideri ora puoi impostare un avviso: se il prezzo scende al tuo importo o sotto, ricevi un messaggio nella tua casella. L’avviso è tuo, non del gruppo, e vale per il gioco in tutti i tuoi gruppi. Trovi tutti gli avvisi nel menu dell’account, in «Avvisi di prezzo», dove puoi anche cercare un gioco che non è in nessuna lista. I prezzi vengono controllati una volta al giorno.',
    },
    nl: {
      title: 'Prijsalarmen',
      body: 'Onder de prijs van een spel op de verlanglijst kun je nu een prijsalarm instellen: daalt de prijs naar jouw bedrag of lager, dan krijg je een bericht in je inbox. Het alarm is van jou, niet van de groep — het geldt voor het spel in al je groepen. Al je alarmen staan in het accountmenu onder ‘Prijsalarmen’, waar je ook een spel kunt zoeken dat op geen enkele lijst staat. Prijzen worden één keer per dag gecontroleerd.',
    },
    pt: {
      title: 'Alertas de preço',
      body: 'Abaixo do preço de um jogo da lista de desejos agora você pode criar um alerta: se o preço cair até o seu valor ou menos, você recebe uma mensagem na caixa de entrada. O alerta é seu, não do grupo — vale para o jogo em todos os seus grupos. Todos os seus alertas ficam no menu da conta, em “Alertas de preço”, onde você também pode procurar um jogo que não está em nenhuma lista. Os preços são verificados uma vez por dia.',
    },
    fi: {
      title: 'Hintahälytykset',
      body: 'Toivelistan pelin hinnan alle voit nyt asettaa hintahälytyksen: kun hinta laskee summaasi tai alle, saat viestin postilaatikkoosi. Hälytys on sinun, ei porukan — se koskee peliä kaikissa porukoissasi. Kaikki hälytyksesi löytyvät tilivalikosta kohdasta ”Hintahälytykset”, jossa voit myös etsiä pelin, joka ei ole millään listalla. Hinnat tarkistetaan kerran päivässä.',
    },
    ko: {
      title: '가격 알림',
      body: '이제 위시리스트 게임의 가격 아래에서 가격 알림을 설정할 수 있어요. 가격이 설정한 금액 이하로 내려가면 받은 편지함으로 알려 드려요. 알림은 모임이 아니라 내 것이라, 내가 속한 모든 모임의 그 게임에 적용돼요. 모든 알림은 계정 메뉴의 “가격 알림”에서 볼 수 있고, 거기서 어떤 목록에도 없는 게임을 검색할 수도 있어요. 가격은 하루에 한 번 확인해요.',
    },
  },
  /*
   * #1515, round invite links. A capability that did not exist: until now a
   * round could only be shared with an account whose username the owner typed.
   * Says where it lives (Einstellungen → „Einladen") and the two limits a
   * reader would otherwise ask about — seven days, revocable.
   */
  {
    revision: '2026-10-08',
    kind: 'new',
    de: {
      title: 'Per Link in die Runde einladen',
      body: 'Unter Einstellungen → „Einladen" kannst du jetzt auch einen Link erstellen und ihn selbst in den Gruppenchat schicken. Wer ihn öffnet und angemeldet ist, tritt der Runde mit einem Klick bei — auf einem eigenen neuen Platz oder auf dem, den du dafür ausgesucht hast. Ein Link gilt sieben Tage, und du kannst ihn jederzeit widerrufen.',
    },
    en: {
      title: 'Invite people to a group with a link',
      body: 'Under Settings → “Invite” you can now also create a link and post it in the group chat yourself. Whoever opens it while signed in joins the group with one tap — on a seat of their own or on the one you picked for them. A link lasts seven days, and you can revoke it at any time.',
    },
    es: {
      title: 'Invitar al grupo con un enlace',
      body: 'En Ajustes → «Invitar» ahora también puedes crear un enlace y mandarlo tú al chat del grupo. Quien lo abra con la sesión iniciada se une al grupo con un toque: en una plaza propia o en la que hayas elegido. Un enlace vale siete días y puedes revocarlo cuando quieras.',
    },
    fr: {
      title: 'Inviter dans un groupe par lien',
      body: 'Dans Réglages → « Inviter », tu peux désormais aussi créer un lien et l’envoyer toi-même dans la discussion du groupe. Qui l’ouvre en étant connecté rejoint le groupe d’un geste — sur une place à lui ou sur celle que tu as choisie. Un lien vaut sept jours, et tu peux le révoquer à tout moment.',
    },
    it: {
      title: 'Invitare nel gruppo con un link',
      body: 'In Impostazioni → «Invita» ora puoi anche creare un link e inviarlo tu nella chat del gruppo. Chi lo apre dopo aver effettuato l’accesso entra nel gruppo con un tocco: su un posto tutto suo o su quello che hai scelto. Un link vale sette giorni e puoi revocarlo in qualsiasi momento.',
    },
    nl: {
      title: 'Uitnodigen voor de groep met een link',
      body: 'Onder Instellingen → ‘Uitnodigen’ kun je nu ook een link maken en die zelf in de groepschat zetten. Wie hem opent terwijl hij is ingelogd, komt met één tik bij de groep — op een eigen plek of op de plek die jij hebt gekozen. Een link is zeven dagen geldig en je kunt hem altijd intrekken.',
    },
    pt: {
      title: 'Convidar para o grupo com um link',
      body: 'Em Configurações → “Convidar” agora você também pode criar um link e mandá-lo você mesmo no chat do grupo. Quem abrir com a sessão iniciada entra no grupo com um toque — num lugar só seu ou no que você escolheu. Um link vale sete dias, e você pode revogá-lo a qualquer momento.',
    },
    fi: {
      title: 'Kutsu porukkaan linkillä',
      body: 'Kohdassa Asetukset → ”Kutsu” voit nyt myös luoda linkin ja lähettää sen itse porukan chattiin. Kirjautunut avaaja liittyy porukkaan yhdellä napautuksella — omalle paikalleen tai sille, jonka valitsit. Linkki on voimassa seitsemän päivää, ja voit perua sen milloin tahansa.',
    },
    ko: {
      title: '링크로 모임에 초대하기',
      body: '이제 설정 → “초대”에서 링크를 만들어 단체 대화방에 직접 보낼 수 있어요. 로그인한 상태로 링크를 연 사람은 한 번만 눌러 모임에 들어와요 — 새 자리로, 또는 여러분이 골라 둔 자리로요. 링크는 7일 동안 유효하고 언제든 취소할 수 있어요.',
    },
  },
  /*
   * #1478, Forest goes live. A capability that did not exist: a sixth design
   * to choose besides Der Tisch, Ocean, Das Programmheft, Die Brücke and
   * Klassisch. Dated after the Brücke entry so every account that has read that
   * one still gets the dot. Like the others, it says where to find it — nobody
   * is moved into it, and the first-start chooser is deliberately NOT asked
   * again. The hub button keeps „Session wirbeln"; it names the stump and the
   * setup's „Laub wirbeln" so a reader who switches recognises the ritual.
   */
  {
    revision: '2026-10-06',
    kind: 'new',
    de: {
      title: 'Forest — ein Design wie eine Lichtung',
      body: 'Neben „Der Tisch", „Ocean", „Das Programmheft", „Die Brücke" und '
        + '„Klassisch" gibt es jetzt „Forest": hell wie eine Lichtung am Waldrand, '
        + 'Laubgrün, Blattecken und Glühwürmchen in der Dämmerung. Alles bleibt an '
        + 'derselben Stelle — Regal, Chronik, Pokale, Session wirbeln; die Spiele '
        + 'einer Session landen dort auf einem Baumstumpf, und gezogen wird mit '
        + '„Laub wirbeln". Wählen kannst du es jederzeit über das Paletten-Symbol '
        + 'oben oder im Konto. Das Design gilt nur für dich; alle anderen in der '
        + 'Runde sehen weiter ihr eigenes.',
    },
    en: {
      title: 'Forest — a design like a clearing',
      body: 'Besides „The Table", „Ocean", „The Programme", „The Bridge" and '
        + '„Classic" there is now „Forest": bright as a clearing at the edge of a '
        + 'wood, leaf green, leaf-shaped corners and fireflies at dusk. Everything '
        + 'stays where it was — Shelf, History, Trophies, Start session; a '
        + 'session\'s games gather on a tree stump there, and the draw is „Whirl '
        + 'the leaves". Choose it any time with the palette icon at the top or in '
        + 'your account. The design is only yours; everyone else in the round '
        + 'keeps seeing their own.',
    },
    es: {
      title: 'Forest: un diseño como un claro del bosque',
      body: 'Además de «La mesa», «Océano», «El Programa», «El puente» y «Clásico» '
        + 'ahora está «Forest»: luminoso como un claro en el linde del bosque, '
        + 'verde hoja, esquinas en forma de hoja y luciérnagas al anochecer. Todo '
        + 'sigue en su sitio: Estantería, Historial, Trofeos, Sortear sesión; allí '
        + 'los juegos de una sesión se reúnen sobre un tocón y el sorteo es '
        + '«Arremolinar las hojas». Puedes elegirlo cuando quieras con el icono de '
        + 'la paleta arriba o en tu cuenta. El diseño es solo tuyo; los demás del '
        + 'grupo siguen viendo el suyo.',
    },
    fr: {
      title: 'Forest — un design comme une clairière',
      body: 'À côté de « La table », « Océan », « Le Programme », « La passerelle » '
        + 'et « Classique », il y a désormais « Forest » : lumineux comme une '
        + 'clairière à l\'orée du bois, vert feuille, coins en forme de feuille et '
        + 'lucioles au crépuscule. Tout reste à sa place — Étagère, Historique, '
        + 'Trophées, Démarrer une session ; les jeux d\'une session s\'y '
        + 'rassemblent sur une souche, et le tirage s\'appelle « Faire '
        + 'tourbillonner les feuilles ». Tu peux le choisir quand tu veux avec '
        + 'l\'icône de palette en haut ou dans ton compte. Le design n\'est que le '
        + 'tien ; les autres du groupe gardent le leur.',
    },
    it: {
      title: 'Forest: un design come una radura',
      body: 'Oltre a «Il tavolo», «Oceano», «Il Programma», «La plancia» e '
        + '«Classico» ora c\'è «Forest»: luminoso come una radura al margine del '
        + 'bosco, verde foglia, angoli a forma di foglia e lucciole al crepuscolo. '
        + 'Tutto resta al suo posto: Scaffale, Cronologia, Trofei, Avvia una '
        + 'sessione; lì i giochi di una sessione si raccolgono su un ceppo e '
        + 'l\'estrazione è «Far turbinare le foglie». Puoi sceglierlo quando vuoi '
        + 'con l\'icona della tavolozza in alto o nel tuo account. Il design è solo '
        + 'tuo; gli altri del gruppo continuano a vedere il proprio.',
    },
    nl: {
      title: 'Forest — een ontwerp als een open plek in het bos',
      body: 'Naast „De tafel", „Oceaan", „Het Programmaboekje", „De brug" en '
        + '„Klassiek" is er nu „Forest": licht als een open plek aan de bosrand, '
        + 'bladgroen, bladvormige hoeken en vuurvliegjes in de schemering. Alles '
        + 'blijft op dezelfde plek — Kast, Geschiedenis, Trofeeën, Sessie starten; '
        + 'de spellen van een sessie verzamelen zich daar op een boomstronk, en '
        + 'geloot wordt met „Bladeren laten dwarrelen". Kies het wanneer je wilt '
        + 'via het paletpictogram bovenaan of in je account. Het ontwerp is alleen '
        + 'van jou; de anderen in de groep blijven hun eigen zien.',
    },
    pt: {
      title: 'Forest — um design como uma clareira',
      body: 'Além de «A mesa», «Oceano», «O Programa», «A ponte» e «Clássico», agora '
        + 'há «Forest»: luminoso como uma clareira à beira do bosque, verde-folha, '
        + 'cantos em forma de folha e pirilampos ao entardecer. Tudo continua no '
        + 'mesmo lugar: Estante, Histórico, Troféus, Iniciar sessão; ali os jogos '
        + 'de uma sessão juntam-se sobre um toco e o sorteio é «Fazer as folhas '
        + 'rodopiar». Escolha-o quando quiser pelo ícone da paleta no topo ou na '
        + 'sua conta. O design é só seu; os outros do grupo continuam a ver o '
        + 'deles.',
    },
    fi: {
      title: 'Forest — ulkoasu kuin metsäaukio',
      body: '”Pöydän”, ”Valtameren”, ”Käsiohjelman”, ”Komentosillan” ja '
        + '”Klassisen” rinnalla on nyt ”Forest”: valoisa kuin aukio metsän '
        + 'laidalla, lehdenvihreä, lehdenmuotoiset kulmat ja tulikärpäsiä '
        + 'hämärässä. Kaikki on yhä samassa paikassa — Hylly, Historia, Palkinnot, '
        + 'Aloita sessio; session pelit kootaan siellä kannon päälle, ja arvonta '
        + 'on ”Pyöräytä lehdet”. Voit valita sen milloin tahansa ylhäällä olevasta '
        + 'palettikuvakkeesta tai tililläsi. Ulkoasu on vain sinun; muut '
        + 'porukassa näkevät edelleen omansa.',
    },
    ko: {
      title: 'Forest — 숲속 빈터 같은 디자인',
      body: '„테이블", „바다", „프로그램북", „함교", „클래식"에 이어 이제 „Forest"가 있습니다. '
        + '숲 가장자리의 빈터처럼 밝고, 잎사귀 초록과 잎 모양 모서리, 해 질 녘의 반딧불이가 '
        + '어우러집니다. 선반, 기록, 트로피, 세션 시작은 모두 그 자리에 있고, 세션의 게임들은 '
        + '나무 그루터기 위에 모이며 추첨은 „낙엽 휘날리기"로 합니다. 언제든 위쪽의 팔레트 '
        + '아이콘이나 계정에서 고를 수 있어요. 디자인은 나에게만 적용되고, 모임의 다른 사람들은 '
        + '계속 각자의 디자인을 봅니다.',
    },
  },
  /*
   * #1249, Die Brücke goes live. A capability that did not exist: a fifth
   * design to choose besides Der Tisch, Ocean, Das Programmheft and Klassisch.
   * Dated after the Programmheft entry (which shipped the same day this was
   * written) so every account that has read that one still gets the dot. Like
   * Ocean's and the Programmheft's, it says where to find it — nobody is moved
   * into it, and the first-start chooser is deliberately NOT asked again. It
   * names the one renamed button („Mission starten") so a reader who switches
   * still finds the hub's main action.
   */
  {
    revision: '2026-10-02',
    kind: 'new',
    de: {
      title: 'Die Brücke — ein Design wie ein Kommandostand',
      body: 'Neben „Der Tisch", „Ocean", „Das Programmheft" und „Klassisch" gibt '
        + 'es jetzt „Die Brücke": dunkler Grund, leuchtende Platten, Cyan und '
        + 'Amber — die Runde auf der Kommandobrücke. Alles bleibt an derselben '
        + 'Stelle — Regal, Chronik, Pokale; nur „Session wirbeln" heißt dort '
        + '„Mission starten". Wählen kannst du es jederzeit über das '
        + 'Paletten-Symbol oben oder im Konto. Das Design gilt nur für dich; alle '
        + 'anderen in der Runde sehen weiter ihr eigenes.',
    },
    en: {
      title: 'The Bridge — a design like a command deck',
      body: 'Besides „The Table", „Ocean", „The Programme" and „Classic" there is '
        + 'now „The Bridge": a dark ground, softly lit plates, cyan and amber — '
        + 'your round on the command bridge. Everything stays where it was — '
        + 'Shelf, History, Trophies; only „Start session" reads „Start mission" '
        + 'there. Choose it any time with the palette icon at the top or in your '
        + 'account. The design is only yours; everyone else in the round keeps '
        + 'seeing their own.',
    },
    es: {
      title: 'El puente: un diseño como una sala de mando',
      body: 'Además de «La mesa», «Océano», «El Programa» y «Clásico» ahora está '
        + '«El puente»: fondo oscuro, placas iluminadas, cian y ámbar; tu grupo en '
        + 'el puente de mando. Todo sigue en su sitio: Estantería, Historial, '
        + 'Trofeos; solo «Sortear sesión» se llama allí «Iniciar misión». Puedes '
        + 'elegirlo cuando quieras con el icono de la paleta arriba o en tu '
        + 'cuenta. El diseño es solo tuyo; los demás del grupo siguen viendo el '
        + 'suyo.',
    },
    fr: {
      title: 'La passerelle — un design comme un poste de commandement',
      body: 'À côté de « La table », « Océan », « Le Programme » et « Classique », '
        + 'il y a désormais « La passerelle » : un fond sombre, des plaques '
        + 'éclairées, du cyan et de l\'ambre — ton groupe sur la passerelle de '
        + 'commandement. Tout reste à sa place — Étagère, Historique, Trophées ; '
        + 'seul « Démarrer une session » y devient « Lancer la mission ». Tu peux '
        + 'le choisir quand tu veux avec l\'icône de palette en haut ou dans ton '
        + 'compte. Le design n\'est que le tien ; les autres du groupe gardent le '
        + 'leur.',
    },
    it: {
      title: 'La plancia: un design come una sala comando',
      body: 'Oltre a «Il tavolo», «Oceano», «Il Programma» e «Classico» ora c\'è '
        + '«La plancia»: fondo scuro, pannelli illuminati, ciano e ambra; il tuo '
        + 'gruppo sulla plancia di comando. Tutto resta al suo posto: Scaffale, '
        + 'Cronologia, Trofei; solo «Avvia una sessione» lì diventa «Avvia '
        + 'missione». Puoi sceglierlo quando vuoi con l\'icona della tavolozza in '
        + 'alto o nel tuo account. Il design è solo tuo; gli altri del gruppo '
        + 'continuano a vedere il proprio.',
    },
    nl: {
      title: 'De brug — een ontwerp als een commandopost',
      body: 'Naast „De tafel", „Oceaan", „Het Programmaboekje" en „Klassiek" is er '
        + 'nu „De brug": een donkere grond, verlichte panelen, cyaan en amber — '
        + 'jullie groep op de commandobrug. Alles blijft op dezelfde plek — Kast, '
        + 'Geschiedenis, Trofeeën; alleen „Sessie starten" heet daar „Missie '
        + 'starten". Kies het wanneer je wilt via het paletpictogram bovenaan of '
        + 'in je account. Het ontwerp is alleen van jou; de anderen in de groep '
        + 'blijven hun eigen zien.',
    },
    pt: {
      title: 'A ponte — um design como uma sala de comando',
      body: 'Além de «A mesa», «Oceano», «O Programa» e «Clássico», agora há «A '
        + 'ponte»: fundo escuro, painéis iluminados, ciano e âmbar — o seu grupo '
        + 'na ponte de comando. Tudo continua no mesmo lugar: Estante, Histórico, '
        + 'Troféus; só «Iniciar sessão» passa a chamar-se «Iniciar missão». '
        + 'Escolha-o quando quiser pelo ícone da paleta no topo ou na sua conta. O '
        + 'design é só seu; os outros do grupo continuam a ver o deles.',
    },
    fi: {
      title: 'Komentosilta — ulkoasu kuin komentokeskus',
      body: '”Pöydän”, ”Valtameren”, ”Käsiohjelman” ja ”Klassisen” rinnalla on nyt '
        + '”Komentosilta”: tumma tausta, valaistut paneelit, syaani ja meripihka — '
        + 'porukkasi komentosillalla. Kaikki on yhä samassa paikassa — Hylly, '
        + 'Historia, Palkinnot; vain ”Aloita sessio” on siellä ”Käynnistä '
        + 'tehtävä”. Voit valita sen milloin tahansa ylhäällä olevasta '
        + 'palettikuvakkeesta tai tililläsi. Ulkoasu on vain sinun; muut '
        + 'porukassa näkevät edelleen omansa.',
    },
    ko: {
      title: '함교 — 지휘실 같은 디자인',
      body: '„테이블", „바다", „프로그램북", „클래식"에 이어 이제 „함교"가 있습니다. 어두운 '
        + '바탕, 빛나는 패널, 청록과 호박색으로 함교 위의 우리 모임을 그립니다. 선반, 기록, '
        + '트로피는 모두 그 자리에 있고, „세션 시작"만 그곳에서 „미션 시작"이 됩니다. 언제든 '
        + '위쪽의 팔레트 아이콘이나 계정에서 고를 수 있어요. 디자인은 나에게만 적용되고, 모임의 '
        + '다른 사람들은 계속 각자의 디자인을 봅니다.',
    },
  },
  /*
   * #1383, Das Programmheft goes live. A capability that did not exist: a
   * fourth design to choose besides Der Tisch, Ocean and Klassisch. Dated after
   * the Abzeichen entry so every account that has read that one still gets the
   * dot. Like Ocean's, it says where to find it — nobody is moved into it, and
   * the first-start chooser is deliberately NOT asked again.
   */
  {
    revision: '2026-10-01',
    kind: 'new',
    de: {
      title: 'Das Programmheft — ein Design wie gedruckt',
      body: 'Neben „Der Tisch", „Ocean" und „Klassisch" gibt es jetzt „Das '
        + 'Programmheft": schwarz auf Papier, große Ziffern und ein einziges Rot, '
        + 'gesetzt wie ein Theaterprogramm. Alles bleibt an derselben Stelle — '
        + 'Regal, Chronik, Pokale, Session wirbeln. Wählen kannst du es jederzeit '
        + 'über das Paletten-Symbol oben oder im Konto. Das Design gilt nur für '
        + 'dich; alle anderen in der Runde sehen weiter ihr eigenes.',
    },
    en: {
      title: 'The Programme — a design like print',
      body: 'Besides „The Table", „Ocean" and „Classic" there is now „The '
        + 'Programme": black on paper, big numbers and a single red, set like a '
        + 'theatre programme. Everything stays where it was — Shelf, History, '
        + 'Trophies, Start session. Choose it any time with the palette icon at '
        + 'the top or in your account. The design is only yours; everyone else in '
        + 'the round keeps seeing their own.',
    },
    es: {
      title: 'El Programa: un diseño como impreso',
      body: 'Además de «La mesa», «Océano» y «Clásico» ahora está «El Programa»: '
        + 'negro sobre papel, cifras grandes y un único rojo, compuesto como un '
        + 'programa de teatro. Todo sigue en su sitio: Estantería, Historial, '
        + 'Trofeos, Sortear sesión. Puedes elegirlo cuando quieras con el icono de '
        + 'la paleta arriba o en tu cuenta. El diseño es solo tuyo; los demás del '
        + 'grupo siguen viendo el suyo.',
    },
    fr: {
      title: 'Le Programme — un design comme imprimé',
      body: 'À côté de « La table », « Océan » et « Classique », il y a désormais '
        + '« Le Programme » : noir sur papier, de grands chiffres et un seul rouge, '
        + 'composé comme un programme de théâtre. Tout reste à sa place — Étagère, '
        + 'Historique, Trophées, Démarrer une session. Tu peux le choisir quand tu '
        + 'veux avec l\'icône de palette en haut ou dans ton compte. Le design '
        + 'n\'est que le tien ; les autres du groupe gardent le leur.',
    },
    it: {
      title: 'Il Programma: un design come stampato',
      body: 'Oltre a «Il tavolo», «Oceano» e «Classico» ora c\'è «Il Programma»: '
        + 'nero su carta, cifre grandi e un solo rosso, composto come un programma '
        + 'di sala. Tutto resta al suo posto: Scaffale, Cronologia, Trofei, Avvia '
        + 'una sessione. Puoi sceglierlo quando vuoi con l\'icona della tavolozza '
        + 'in alto o nel tuo account. Il design è solo tuo; gli altri del gruppo '
        + 'continuano a vedere il proprio.',
    },
    nl: {
      title: 'Het Programmaboekje — een ontwerp als gedrukt',
      body: 'Naast „De tafel", „Oceaan" en „Klassiek" is er nu „Het '
        + 'Programmaboekje": zwart op papier, grote cijfers en één enkel rood, '
        + 'gezet als een theaterprogramma. Alles blijft op dezelfde plek — Kast, '
        + 'Geschiedenis, Trofeeën, Sessie starten. Kies het wanneer je wilt via het '
        + 'paletpictogram bovenaan of in je account. Het ontwerp is alleen van '
        + 'jou; de anderen in de groep blijven hun eigen zien.',
    },
    pt: {
      title: 'O Programa — um design como impresso',
      body: 'Além de «A mesa», «Oceano» e «Clássico», agora há «O Programa»: preto '
        + 'sobre papel, números grandes e um único vermelho, composto como um '
        + 'programa de teatro. Tudo continua no mesmo lugar: Estante, Histórico, '
        + 'Troféus, Iniciar sessão. Escolha-o quando quiser pelo ícone da paleta '
        + 'no topo ou na sua conta. O design é só seu; os outros do grupo '
        + 'continuam a ver o deles.',
    },
    fi: {
      title: 'Käsiohjelma — ulkoasu kuin painettu',
      body: '”Pöydän”, ”Valtameren” ja ”Klassisen” rinnalla on nyt '
        + '”Käsiohjelma”: mustaa paperilla, isot numerot ja yksi ainoa punainen, '
        + 'taitettu kuin teatterin käsiohjelma. Kaikki on yhä samassa paikassa — '
        + 'Hylly, Historia, Palkinnot, Aloita sessio. Voit valita sen milloin '
        + 'tahansa ylhäällä olevasta palettikuvakkeesta tai tililläsi. Ulkoasu on '
        + 'vain sinun; muut porukassa näkevät edelleen omansa.',
    },
    ko: {
      title: '프로그램북 — 인쇄물 같은 디자인',
      body: '„테이블", „바다", „클래식"에 이어 이제 „프로그램북"이 있습니다. 종이 위의 검정, 큰 '
        + '숫자, 단 하나의 빨강으로 공연 프로그램처럼 짜였습니다. 선반, 기록, 트로피, 세션 '
        + '시작은 모두 그 자리에 있습니다. 언제든 위쪽의 팔레트 아이콘이나 계정에서 고를 수 '
        + '있어요. 디자인은 나에게만 적용되고, 모임의 다른 사람들은 계속 각자의 디자인을 봅니다.',
    },
  },
  /*
   * #1388, Abzeichen. A capability that did not exist: marks a round and its
   * people earn by playing, derived from the sessions already recorded — plus
   * #1389's account tier on the profile and in the friends' feed. Dated
   * the day after Ocean's entry so every account that has read that one still
   * gets the dot.
   */
  {
    revision: '2026-09-28',
    kind: 'new',
    de: {
      title: 'Abzeichen für eure Runde',
      body: 'Unter Pokale gibt es jetzt Abzeichen — für die Runde und für jede '
        + 'Person: der erste Sieg, zehn Sessions, ein Spiel, das immer wieder auf '
        + 'den Tisch kommt. Sie ergeben sich aus den Sessions, die ihr schon '
        + 'eingetragen habt. Was neu dazukommt, zeigt das Ergebnis der Session, '
        + 'und die Chronik vermerkt es unter der Session, in der es verdient wurde. '
        + 'Dazu zeigt dein Profil vier Konto-Abzeichen über alle Runden, und unter '
        + '„Neues aus dem Freundeskreis" sehen Freunde, wenn du eine neue Stufe '
        + 'erreichst.',
    },
    en: {
      title: 'Badges for your round',
      body: 'Trophies now has badges — for the round and for each person: the '
        + 'first win, ten sessions, a game that keeps coming back to the table. '
        + 'They come from the sessions you have already recorded. A new one shows '
        + 'on the session\'s result, and the History notes it under the session '
        + 'that earned it. '
        + 'Your profile also shows four account badges across all your rounds, and '
        + 'friends see under Friends’ activity when you reach a new tier.',
    },
    es: {
      title: 'Insignias para tu grupo',
      body: 'En Trofeos ahora hay insignias, para el grupo y para cada persona: '
        + 'la primera victoria, diez sesiones, un juego que vuelve una y otra vez '
        + 'a la mesa. Salen de las sesiones que ya habéis registrado. Las nuevas '
        + 'aparecen en el resultado de la sesión, y el Historial las anota bajo la '
        + 'sesión en que se ganaron. '
        + 'Tu perfil muestra además cuatro insignias de cuenta de todos tus grupos,'
        + ' y tus amigos ven en «Actividad de tus amigos» cuando alcanzas un nuevo '
        + 'nivel.',
    },
    fr: {
      title: 'Des badges pour votre groupe',
      body: 'Trophées propose maintenant des badges, pour le groupe et pour chaque '
        + 'personne : la première victoire, dix sessions, un jeu qui revient sans '
        + 'cesse sur la table. Ils découlent des sessions déjà enregistrées. Un '
        + 'nouveau badge apparaît sur le résultat de la session, et l\'Historique '
        + 'le note sous la session où il a été gagné. '
        + 'Ton profil affiche aussi quatre badges de compte, tous groupes '
        + 'confondus, et tes amis voient dans « Activité de tes amis » quand tu '
        + 'atteins un nouveau palier.',
    },
    it: {
      title: 'Distintivi per il vostro gruppo',
      body: 'In Trofei ora ci sono i distintivi, per il gruppo e per ogni persona: '
        + 'la prima vittoria, dieci sessioni, un gioco che torna sempre in tavola. '
        + 'Nascono dalle sessioni che avete già registrato. Quelli nuovi compaiono '
        + 'nel risultato della sessione, e la Cronologia li annota sotto la '
        + 'sessione in cui sono stati ottenuti. '
        + 'Il tuo profilo mostra anche quattro distintivi dell\'account su tutti i '
        + 'gruppi, e gli amici vedono in «Attività degli amici» quando raggiungi un'
        + ' nuovo livello.',
    },
    nl: {
      title: 'Badges voor jullie groep',
      body: 'Bij Trofeeën zijn er nu badges, voor de groep en voor iedereen: de '
        + 'eerste overwinning, tien sessies, een spel dat steeds weer op tafel '
        + 'komt. Ze volgen uit de sessies die jullie al hebben vastgelegd. Een '
        + 'nieuwe verschijnt bij de uitslag van de sessie, en de Geschiedenis zet '
        + 'hem onder de sessie waarin hij verdiend is. '
        + 'Je profiel toont ook vier accountbadges over al je groepen, en vrienden '
        + 'zien bij „Activiteit van vrienden" wanneer je een nieuw niveau haalt.',
    },
    pt: {
      title: 'Insígnias para o vosso grupo',
      body: 'Em Troféus há agora insígnias, para o grupo e para cada pessoa: a '
        + 'primeira vitória, dez sessões, um jogo que volta sempre à mesa. Vêm das '
        + 'sessões que já registaram. As novas aparecem no resultado da sessão, e '
        + 'o Histórico regista-as por baixo da sessão em que foram conquistadas. '
        + 'O teu perfil mostra também quatro insígnias de conta de todos os grupos,'
        + ' e os amigos veem em «Atividade dos amigos» quando chegas a um novo '
        + 'nível.',
    },
    fi: {
      title: 'Merkit porukallenne',
      body: 'Palkinnoissa on nyt merkkejä, porukalle ja jokaiselle: ensimmäinen '
        + 'voitto, kymmenen sessiota, peli joka palaa pöytään yhä uudelleen. Ne '
        + 'syntyvät sessioista, jotka olette jo kirjanneet. Uusi merkki näkyy '
        + 'session tuloksessa, ja Historia merkitsee sen sen session alle, jossa '
        + 'se ansaittiin. '
        + 'Profiilisi näyttää lisäksi neljä tilimerkkiä kaikista porukoistasi, ja '
        + 'kaverit näkevät Kavereiden toiminnassa, kun saavutat uuden tason.',
    },
    ko: {
      title: '모임을 위한 배지',
      body: '이제 트로피에 배지가 있어요. 모임과 한 사람 한 사람을 위한 것으로, 첫 승리, '
        + '세션 10회, 계속 테이블에 다시 오르는 게임 같은 것들이에요. 이미 기록한 '
        + '세션에서 생겨나요. 새 배지는 세션 결과에 나타나고, 기록에는 그 배지를 얻은 '
        + '세션 아래에 남아요. '
        + '프로필에는 모든 모임을 합친 계정 배지 네 개도 보이고, 새 단계에 오르면 친구들이 ‘친구들의 활동’에서 볼 수 있어요.',
    },
  },
  /*
   * #1222, Ocean goes live. A capability that did not exist: a second design
   * to choose besides Der Tisch and Klassisch. Dated the day after the saved
   * filters' entry, because an equal date would leave every account that has
   * read that one without the dot. It says where to find it, since nobody is
   * moved into it — the first-start chooser is deliberately NOT asked again.
   */
  {
    revision: '2026-09-27',
    kind: 'new',
    de: {
      title: 'Ocean — ein helles Design zur Wahl',
      body: 'Neben „Der Tisch" und „Klassisch" gibt es jetzt „Ocean": hell, '
        + 'wasserblau und mit runden Formen, als läge alles am Strand. Alles '
        + 'bleibt an derselben Stelle — Regal, Chronik, Pokale, Session wirbeln. '
        + 'Wählen kannst du es jederzeit im Konto. Das Design gilt nur für dich; '
        + 'alle anderen in der Runde sehen weiter ihr eigenes.',
    },
    en: {
      title: 'Ocean — a light design to choose',
      body: 'Besides „The Table" and „Classic" there is now „Ocean": light, '
        + 'water-blue and rounded, as if everything lay on the beach. Everything '
        + 'stays where it was — Shelf, History, Trophies, Start session. Choose '
        + 'it any time in your account. The design is only yours; everyone else '
        + 'in the round keeps seeing their own.',
    },
    es: {
      title: 'Océano: un diseño claro para elegir',
      body: 'Además de «La mesa» y «Clásico» ahora está «Océano»: claro, azul '
        + 'agua y de formas redondeadas, como si todo estuviera en la playa. Todo '
        + 'sigue en su sitio: Estantería, Historial, Trofeos, Sortear sesión. '
        + 'Puedes elegirlo cuando quieras en tu cuenta. El diseño es solo tuyo; '
        + 'los demás del grupo siguen viendo el suyo.',
    },
    fr: {
      title: 'Océan — un design clair au choix',
      body: 'À côté de « La table » et « Classique », il y a désormais « Océan » : '
        + 'clair, bleu d\'eau et tout en rondeurs, comme si tout était posé sur la '
        + 'plage. Tout reste à sa place — Étagère, Historique, Trophées, Démarrer '
        + 'une session. Tu peux le choisir quand tu veux dans ton compte. Le design '
        + 'n\'est que le tien ; les autres du groupe gardent le leur.',
    },
    it: {
      title: 'Oceano: un design chiaro da scegliere',
      body: 'Oltre a «Il tavolo» e «Classico» ora c\'è «Oceano»: chiaro, azzurro '
        + 'acqua e dalle forme arrotondate, come se tutto fosse in spiaggia. Tutto '
        + 'resta al suo posto: Scaffale, Cronologia, Trofei, Avvia una sessione. '
        + 'Puoi sceglierlo quando vuoi nel tuo account. Il design è solo tuo; gli '
        + 'altri del gruppo continuano a vedere il proprio.',
    },
    nl: {
      title: 'Oceaan — een licht ontwerp om te kiezen',
      body: 'Naast „De tafel" en „Klassiek" is er nu „Oceaan": licht, waterblauw '
        + 'en met ronde vormen, alsof alles op het strand ligt. Alles blijft op '
        + 'dezelfde plek — Kast, Geschiedenis, Trofeeën, Sessie starten. Kies het '
        + 'wanneer je wilt in je account. Het ontwerp is alleen van jou; de '
        + 'anderen in de groep blijven hun eigen zien.',
    },
    pt: {
      title: 'Oceano — um design claro para escolher',
      body: 'Além de «A mesa» e «Clássico», agora há «Oceano»: claro, azul-água e '
        + 'com formas arredondadas, como se tudo estivesse na praia. Tudo continua '
        + 'no mesmo lugar: Estante, Histórico, Troféus, Iniciar sessão. Escolha-o '
        + 'quando quiser na sua conta. O design é só seu; os outros do grupo '
        + 'continuam a ver o deles.',
    },
    fi: {
      title: 'Valtameri — vaalea ulkoasu valittavaksi',
      body: '”Pöydän” ja ”Klassisen” rinnalla on nyt ”Valtameri”: vaalea, '
        + 'vedensininen ja pyöreämuotoinen, kuin kaikki olisi rannalla. Kaikki on '
        + 'yhä samassa paikassa — Hylly, Historia, Palkinnot, Aloita sessio. Voit '
        + 'valita sen milloin tahansa tililläsi. Ulkoasu on vain sinun; muut '
        + 'porukassa näkevät edelleen omansa.',
    },
    ko: {
      title: '바다 — 고를 수 있는 밝은 디자인',
      body: '„테이블"과 „클래식"에 이어 이제 „바다"가 있습니다. 밝은 물빛에 둥근 모양으로, 모든 '
        + '것이 해변에 놓인 것처럼 보입니다. 선반, 기록, 트로피, 세션 시작은 모두 그 자리에 '
        + '있습니다. 언제든 계정에서 고를 수 있어요. 디자인은 나에게만 적용되고, 모임의 다른 '
        + '사람들은 계속 각자의 디자인을 봅니다.',
    },
  },
  /*
   * #1328. A capability that did not exist: a round remembered exactly ONE
   * draw (the last), so a group with two recurring evenings re-picked the other
   * one every time. Dated the day after the flip's entry, because an equal date
   * would leave every account that has read the flip without the dot.
   */
  {
    revision: '2026-09-26',
    kind: 'new',
    de: {
      title: 'Filter speichern',
      body: 'Zieht eure Runde immer wieder auf dieselbe Art? Stellt die Session '
        + 'einmal ein — Tags, Filter, Anzahl und wer mitspielt — und tippt auf '
        + '„Filter speichern". Gespeicherte Filter erscheinen auf dem Start als '
        + 'Schnellstart, für alle in der Runde, und öffnen „Session wirbeln" mit '
        + 'allem schon eingestellt. Umbenennen, sortieren und löschen könnt ihr '
        + 'sie in den Einstellungen der Runde.',
    },
    en: {
      title: 'Save your filters',
      body: 'Does your round keep drawing the same way? Set the session up once — '
        + 'tags, filters, count and who is playing — and tap „Save filter". Saved '
        + 'filters appear on Start as quick-start chips, for everyone in the round, '
        + 'and open „Start session" with everything already set. Rename, reorder '
        + 'and delete them in the round\'s Settings.',
    },
    es: {
      title: 'Guarda tus filtros',
      body: '¿Vuestro grupo sortea siempre de la misma manera? Configurad la '
        + 'sesión una vez —etiquetas, filtros, cantidad y quién juega— y tocad '
        + '«Guardar filtro». Los filtros guardados aparecen en Inicio como inicio '
        + 'rápido, para todo el grupo, y abren «Sortear sesión» con todo listo. '
        + 'Podéis cambiarles el nombre, ordenarlos y eliminarlos en los Ajustes '
        + 'del grupo.',
    },
    fr: {
      title: 'Enregistrez vos filtres',
      body: 'Votre groupe tire toujours de la même façon ? Réglez la session une '
        + 'fois — étiquettes, filtres, nombre et qui joue — puis touchez « '
        + 'Enregistrer le filtre ». Les filtres enregistrés apparaissent dans '
        + 'Démarrer en démarrage rapide, pour tout le groupe, et ouvrent « Démarrer '
        + 'une session » avec tout déjà réglé. Renommez-les, triez-les et '
        + 'supprimez-les dans les Réglages du groupe.',
    },
    it: {
      title: 'Salva i tuoi filtri',
      body: 'Il vostro gruppo estrae sempre allo stesso modo? Impostate la '
        + 'sessione una volta — etichette, filtri, numero e chi gioca — e toccate '
        + '«Salva filtro». I filtri salvati compaiono in Avvia come avvio rapido, '
        + 'per tutto il gruppo, e aprono «Avvia una sessione» con tutto già '
        + 'impostato. Rinominateli, riordinateli ed eliminateli nelle '
        + 'Impostazioni del gruppo.',
    },
    nl: {
      title: 'Filters opslaan',
      body: 'Trekt jullie groep steeds op dezelfde manier? Stel de sessie één keer '
        + 'in — labels, filters, aantal en wie meespeelt — en tik op „Filter '
        + 'opslaan". Opgeslagen filters staan bij Start als snelle start, voor '
        + 'iedereen in de groep, en openen „Sessie starten" met alles al ingesteld. '
        + 'Hernoemen, sorteren en verwijderen doe je in de Instellingen van de '
        + 'groep.',
    },
    pt: {
      title: 'Guarde os seus filtros',
      body: 'O vosso grupo sorteia sempre da mesma forma? Configurem a sessão uma '
        + 'vez — etiquetas, filtros, quantidade e quem joga — e toquem em «Guardar '
        + 'filtro». Os filtros guardados aparecem em Início como começo rápido, '
        + 'para todo o grupo, e abrem «Iniciar sessão» com tudo já configurado. '
        + 'Mudem o nome, ordenem e excluam-nos nas Configurações do grupo.',
    },
    fi: {
      title: 'Tallenna suodattimet',
      body: 'Arpooko porukkanne aina samalla tavalla? Määritä sessio kerran — '
        + 'tunnisteet, suodattimet, määrä ja ketkä pelaavat — ja napauta '
        + '”Tallenna suodatin”. Tallennetut suodattimet näkyvät Aloitus-näkymässä '
        + 'pikavalintoina koko porukalle ja avaavat ”Aloita sessio” -näkymän '
        + 'valmiiksi säädettynä. Nimeä, järjestä ja poista niitä porukan '
        + 'Asetuksissa.',
    },
    ko: {
      title: '필터 저장',
      body: '모임이 늘 같은 방식으로 뽑나요? 태그, 필터, 개수, 함께하는 사람까지 세션을 한 번 설정하고 '
        + '„필터 저장"을 누르세요. 저장된 필터는 모임의 모든 사람에게 시작 화면의 빠른 시작으로 '
        + '보이고, 모든 설정이 된 채로 „세션 시작"을 엽니다. 이름 바꾸기, 순서 변경, 삭제는 모임 '
        + '설정에서 할 수 있어요.',
    },
  },
  /*
   * #1202, the flip. Clears the bar although it is not a new feature in the
   * usual sense: every account wakes up in a different look, and the one thing
   * a reader needs to find is how to get the old one back. So the entry says
   * that before anything else, and says plainly what went (the rounds' palettes
   * and worlds) and what replaced it (the colour marker).
   */
  {
    revision: '2026-09-25',
    kind: 'new',
    de: {
      title: 'Der Tisch — ein neues Aussehen, und Klassisch bleibt',
      body: 'Spielwirbel trägt jetzt „Der Tisch": dunkler Filz, Messing und '
        + 'Papierkarten, als läge alles auf dem Spieltisch. Alles liegt weiter an '
        + 'derselben Stelle — Regal, Chronik, Pokale, Session wirbeln. Wer lieber '
        + 'beim bisherigen Aussehen bleibt, wählt „Klassisch": beim ersten Öffnen '
        + 'oder jederzeit im Konto. Das Design gilt für dich, nicht für die Runde. '
        + 'Die Farbschemata und Welten der Runden gibt es dafür nicht mehr — jede '
        + 'Runde trägt stattdessen einen Farbmarker, den alle in der Runde sehen, '
        + 'jede und jeder im eigenen Design.',
    },
    en: {
      title: 'The Table — a new look, and Classic stays',
      body: 'Spielwirbel now wears „The Table": dark felt, brass and paper cards, '
        + 'as if everything lay on the games table. Everything is still where it '
        + 'was — Shelf, History, Trophies, Start session. If you would rather keep '
        + 'the old look, choose „Classic": when you first open the app, or any time '
        + 'in your account. The design is yours, not the round\'s. In return, '
        + 'rounds no longer have their own colour schemes and worlds — each round '
        + 'carries a colour marker instead, which everyone in it sees, each in '
        + 'their own design.',
    },
    es: {
      title: 'La mesa: un aspecto nuevo, y Clásico se queda',
      body: 'Spielwirbel viste ahora «La mesa»: fieltro oscuro, latón y tarjetas '
        + 'de papel, como si todo estuviera sobre la mesa de juego. Todo sigue en '
        + 'su sitio: Estantería, Historial, Trofeos, Sortear sesión. Si prefieres '
        + 'el aspecto de siempre, elige «Clásico» al abrir la app por primera vez '
        + 'o cuando quieras en tu cuenta. El diseño es tuyo, no del grupo. A '
        + 'cambio, los grupos ya no tienen esquemas de color ni mundos propios: '
        + 'cada grupo lleva un marcador de color que todos ven, cada cual en su '
        + 'propio diseño.',
    },
    fr: {
      title: 'La table — un nouveau look, et Classique reste',
      body: 'Spielwirbel porte désormais « La table » : feutre sombre, laiton et '
        + 'cartes de papier, comme si tout était posé sur la table de jeu. Tout '
        + 'reste à sa place — Étagère, Historique, Trophées, Démarrer une session. '
        + 'Si tu préfères l\'aspect d\'avant, choisis « Classique » à la première '
        + 'ouverture ou quand tu veux dans ton compte. Le design est le tien, pas '
        + 'celui du groupe. En contrepartie, les groupes n\'ont plus leurs propres '
        + 'palettes ni leurs mondes : chaque groupe porte un marqueur de couleur '
        + 'que tout le monde voit, chacun dans son propre design.',
    },
    it: {
      title: 'Il tavolo: un aspetto nuovo, e Classico resta',
      body: 'Spielwirbel ora veste «Il tavolo»: feltro scuro, ottone e carte di '
        + 'carta, come se tutto fosse sul tavolo da gioco. Tutto è ancora al suo '
        + 'posto: Scaffale, Cronologia, Trofei, Avvia una sessione. Se preferisci '
        + 'l\'aspetto di prima, scegli «Classico» alla prima apertura o quando vuoi '
        + 'nel tuo account. Il design è tuo, non del gruppo. In cambio i gruppi '
        + 'non hanno più schemi di colore e mondi propri: ogni gruppo porta un '
        + 'marcatore di colore che tutti vedono, ciascuno nel proprio design.',
    },
    nl: {
      title: 'De tafel — een nieuw uiterlijk, en Klassiek blijft',
      body: 'Spielwirbel draagt nu „De tafel": donker vilt, messing en papieren '
        + 'kaarten, alsof alles op de speltafel ligt. Alles staat nog op dezelfde '
        + 'plek — Kast, Geschiedenis, Trofeeën, Sessie starten. Blijf je liever bij '
        + 'het oude uiterlijk, kies dan „Klassiek": bij de eerste keer openen of '
        + 'wanneer je wilt in je account. Het ontwerp is van jou, niet van de '
        + 'groep. Daarvoor hebben groepen geen eigen kleurenschema\'s en werelden '
        + 'meer — elke groep draagt in plaats daarvan een kleurmarkering die '
        + 'iedereen ziet, ieder in het eigen ontwerp.',
    },
    pt: {
      title: 'A mesa — um visual novo, e o Clássico continua',
      body: 'O Spielwirbel agora veste «A mesa»: feltro escuro, latão e cartões '
        + 'de papel, como se tudo estivesse sobre a mesa de jogo. Tudo continua no '
        + 'mesmo lugar: Estante, Histórico, Troféus, Iniciar sessão. Se preferir o '
        + 'visual de antes, escolha «Clássico» ao abrir o app pela primeira vez ou '
        + 'quando quiser na sua conta. O design é seu, não do grupo. Em troca, os '
        + 'grupos deixam de ter esquemas de cores e mundos próprios: cada grupo '
        + 'leva um marcador de cor que todos veem, cada um no seu próprio design.',
    },
    fi: {
      title: 'Pöytä — uusi ilme, ja Klassinen jää',
      body: 'Spielwirbelin ilme on nyt ”Pöytä”: tumma huopa, messinki ja '
        + 'paperikortit, kuin kaikki olisi pelipöydällä. Kaikki on yhä samassa '
        + 'paikassa — Hylly, Historia, Palkinnot, Aloita sessio. Jos pidät '
        + 'vanhasta ilmeestä, valitse ”Klassinen”, kun avaat sovelluksen '
        + 'ensimmäisen kerran, tai milloin tahansa tililläsi. Ulkoasu on sinun, ei '
        + 'porukan. Porukoilla ei sen vuoksi ole enää omia värimaailmoja eikä '
        + 'maailmoja — jokaisella porukalla on sen sijaan värimerkki, jonka kaikki '
        + 'näkevät, kukin omassa ulkoasussaan.',
    },
    ko: {
      title: '테이블 — 새로운 모습, 클래식도 그대로',
      body: '이제 Spielwirbel은 „테이블" 디자인을 입습니다. 어두운 펠트, 황동, 종이 카드로 모든 것이 '
        + '게임 테이블 위에 놓인 것처럼 보입니다. 선반, 기록, 트로피, 세션 시작은 모두 그 자리에 '
        + '있습니다. 이전 모습이 더 좋다면 처음 열 때나 언제든 계정에서 „클래식"을 고르세요. 디자인은 '
        + '모임이 아니라 나에게 적용됩니다. 대신 모임마다 따로 있던 색 구성과 월드는 없어지고, 각 '
        + '모임에는 모두가 각자의 디자인으로 보는 색상 마커가 붙습니다.',
    },
  },
  /*
   * #1147. A capability that did not exist: a player in three rounds had three
   * unconnected Rückblicke and no answer to „wie war mein Jahr?". Own profile
   * only, so the entry says so.
   */
  {
    revision: '2026-09-24',
    kind: 'new',
    de: {
      title: 'Dein Rückblick — dein Monat, dein Jahr, über alle Runden',
      body: 'Auf deinem eigenen Profil findest du jetzt „Dein Rückblick": Wähle '
        + 'einen Monat oder ein Jahr und sieh, wie viele Sessions du gespielt hast, '
        + 'welches Spiel am häufigsten auf dem Tisch lag, welches du am besten '
        + 'bewertet hast und was du zum ersten Mal ausprobiert hast — über alle '
        + 'deine Runden zusammen. Nur du siehst ihn, und mit „Teilen" wird daraus '
        + 'ein Bild für den Gruppenchat.',
    },
    en: {
      title: 'Your recap — your month, your year, across all rounds',
      body: 'Your own profile now has „Your recap": pick a month or a year and see '
        + 'how many sessions you played, which game hit the table most, which one '
        + 'you rated highest and what you tried for the first time — across all of '
        + 'your rounds together. Only you can see it, and „Share" turns it into a '
        + 'picture for the group chat.',
    },
    es: {
      title: 'Tu resumen: tu mes, tu año, en todos tus grupos',
      body: 'Tu propio perfil tiene ahora «Tu resumen»: elige un mes o un año y mira '
        + 'cuántas sesiones jugaste, qué juego salió más a la mesa, cuál valoraste '
        + 'mejor y qué probaste por primera vez, sumando todos tus grupos. Solo tú '
        + 'puedes verlo, y «Compartir» lo convierte en una imagen para el chat del '
        + 'grupo.',
    },
    fr: {
      title: 'Ton bilan — ton mois, ton année, dans tous tes groupes',
      body: 'Ton propre profil propose désormais « Ton bilan » : choisis un mois ou '
        + 'une année et vois combien de sessions tu as jouées, quel jeu est le plus '
        + 'souvent sorti, lequel tu as le mieux noté et ce que tu as découvert — '
        + 'tous tes groupes réunis. Toi seul·e le vois, et « Partager » en fait une '
        + 'image pour le chat du groupe.',
    },
    it: {
      title: 'Il tuo riepilogo: il tuo mese, il tuo anno, in tutti i gruppi',
      body: 'Il tuo profilo ha ora «Il tuo riepilogo»: scegli un mese o un anno e '
        + 'guarda quante sessioni hai giocato, quale gioco è finito più spesso sul '
        + 'tavolo, quale hai votato meglio e cosa hai provato per la prima volta, '
        + 'sommando tutti i tuoi gruppi. Lo vedi solo tu, e «Condividi» lo '
        + 'trasforma in un’immagine per la chat del gruppo.',
    },
    nl: {
      title: 'Jouw terugblik — jouw maand, jouw jaar, over al je groepen',
      body: 'Je eigen profiel heeft nu „Jouw terugblik": kies een maand of een jaar '
        + 'en zie hoeveel sessies je speelde, welk spel het vaakst op tafel lag, '
        + 'welk je het hoogst beoordeelde en wat je voor het eerst speelde — over '
        + 'al je groepen samen. Alleen jij ziet hem, en met „Delen" wordt het een '
        + 'afbeelding voor de groepschat.',
    },
    pt: {
      title: 'Seu resumo — seu mês, seu ano, em todos os grupos',
      body: 'Seu próprio perfil agora tem «Seu resumo»: escolha um mês ou um ano e '
        + 'veja quantas sessões você jogou, qual jogo foi mais vezes para a mesa, '
        + 'qual você avaliou melhor e o que jogou pela primeira vez, somando todos '
        + 'os seus grupos. Só você vê, e «Compartilhar» transforma tudo numa imagem '
        + 'para o chat do grupo.',
    },
    fi: {
      title: 'Sinun katsauksesi — kuukautesi ja vuotesi kaikissa ryhmissä',
      body: 'Omassa profiilissasi on nyt ”Sinun katsauksesi”: valitse kuukausi tai '
        + 'vuosi ja näe, montako sessiota pelasit, mikä peli oli useimmin pöydässä, '
        + 'minkä arvioit parhaaksi ja mitä kokeilit ensimmäistä kertaa — kaikki '
        + 'ryhmäsi yhteensä. Vain sinä näet sen, ja ”Jaa” tekee siitä kuvan '
        + 'ryhmän chattiin.',
    },
    ko: {
      title: '나의 돌아보기 — 모든 모임에서의 나의 한 달, 나의 한 해',
      body: '이제 내 프로필에 „나의 돌아보기"가 있어요. 한 달이나 한 해를 고르면 '
        + '모든 모임을 합쳐서 세션을 몇 번 했는지, 어떤 게임을 가장 많이 했는지, '
        + '내가 가장 높게 평가한 게임과 처음 해 본 게임을 볼 수 있어요. 나만 볼 수 '
        + '있고, „공유"를 누르면 단체 채팅방에 보낼 이미지가 만들어져요.',
    },
  },
  /*
   * Clears the bar on the SECOND half rather than the first. The previews are a
   * restructure of a screen that already existed — worth describing, not worth a
   * dot on its own. The full-screen rating card is the capability: a shared phone
   * going round the table now shows one game and one question, with nothing on it
   * that leaves the vote, which is a thing the card could not do before.
   */
  {
    revision: '2026-09-22',
    kind: 'improved',
    de: {
      title: 'Die Abstimmung läuft jetzt bildschirmfüllend — und der Start-Tab zeigt, was in der Runde steckt',
      body: 'Während des Wertens füllt die Karte den ganzen Bildschirm: keine '
        + 'obere Leiste, keine Navigation, nur das Spiel und die Frage. Das Gerät '
        + 'kann so ohne Sorge weitergegeben werden — der Pfeil oben links bleibt '
        + 'der Weg zurück. Der Start-Tab einer Runde zeigt außerdem neu eine '
        + 'Vorschau auf Regal, Pokale und Chronik: ein paar Cover mit Anzahl, die '
        + 'oberen drei der Ruhmeshalle, und wie viele Sessions es gab. Darunter '
        + 'liegen unter „Nicht im Regal" Aussortiert, Durchgespielt, Wunschliste '
        + 'und Könnte euch gefallen beieinander.',
    },
    en: {
      title: 'Voting now fills the screen — and the Start tab shows what is in the round',
      body: 'While you are rating, the card fills the whole screen: no top bar, no '
        + 'navigation, just the game and the question. That makes a shared device '
        + 'safe to hand on — the arrow in the top left is still the way back. A '
        + "round's Start tab also previews Regal, Pokale and Chronik now: a few "
        + 'covers with the count, the top three of the standings, and how many '
        + 'sessions there have been. Below that, „Nicht im Regal" gathers '
        + 'Aussortiert, Durchgespielt, Wunschliste and Könnte euch gefallen in one '
        + 'place.',
    },
    es: {
      title: 'La votación ocupa ahora toda la pantalla, y la pestaña Inicio muestra lo que hay en el grupo',
      body: 'Mientras valoras, la tarjeta ocupa toda la pantalla: sin barra '
        + 'superior y sin navegación, solo el juego y la pregunta. Así el móvil '
        + 'compartido se puede pasar sin miedo; la flecha de arriba a la izquierda '
        + 'sigue siendo la salida. La pestaña Inicio de un grupo muestra además '
        + 'una vista previa de Regal, Pokale y Chronik: unas portadas con el '
        + 'número, los tres primeros de la clasificación y cuántas '
        + 'sesiones ha habido. Debajo, «Nicht im Regal» reúne Aussortiert, '
        + 'Durchgespielt, Wunschliste y Könnte euch gefallen.',
    },
    fr: {
      title: "Le vote occupe maintenant tout l'écran, et l'onglet Accueil montre ce qu'il y a dans le groupe",
      body: "Pendant que vous notez, la carte occupe tout l'écran : pas de barre "
        + "du haut, pas de navigation, juste le jeu et la question. Le téléphone "
        + "partagé se passe ainsi sans crainte ; la flèche en haut à gauche reste "
        + "la sortie. L'onglet Accueil d'un groupe présente aussi un aperçu de "
        + "Regal, Pokale et Chronik : quelques jaquettes avec le nombre, les trois "
        + "premiers du classement, et le nombre de sessions. En dessous, "
        + "« Nicht im Regal » rassemble Aussortiert, Durchgespielt, Wunschliste et "
        + "Könnte euch gefallen.",
    },
    it: {
      title: 'La votazione ora occupa tutto lo schermo, e la scheda Inizio mostra cosa c\'è nel gruppo',
      body: 'Mentre valuti, la carta occupa tutto lo schermo: nessuna barra in '
        + 'alto, nessuna navigazione, solo il gioco e la domanda. Così il telefono '
        + 'condiviso si passa senza timori; la freccia in alto a sinistra resta la '
        + 'via d\'uscita. La scheda Inizio di un gruppo mostra inoltre un\'anteprima '
        + 'di Regal, Pokale e Chronik: alcune copertine con il numero, i primi tre '
        + 'della classifica e quante sessioni ci sono state. Sotto, «Nicht im '
        + 'Regal» raccoglie Aussortiert, Durchgespielt, Wunschliste e Könnte euch '
        + 'gefallen.',
    },
    nl: {
      title: 'Stemmen vult nu het hele scherm, en het tabblad Start laat zien wat er in de groep zit',
      body: 'Terwijl je waardeert, vult de kaart het hele scherm: geen bovenbalk, '
        + 'geen navigatie, alleen het spel en de vraag. Zo kan een gedeelde '
        + 'telefoon zonder zorgen worden doorgegeven; de pijl linksboven blijft de '
        + 'weg terug. Het tabblad Start van een groep laat daarnaast een voorbeeld '
        + 'zien van Regal, Pokale en Chronik: een paar covers met het aantal, de '
        + 'top drie van de ranglijst, en hoeveel sessies er zijn geweest. '
        + 'Daaronder brengt „Nicht im Regal" Aussortiert, Durchgespielt, '
        + 'Wunschliste en Könnte euch gefallen samen.',
    },
    pt: {
      title: 'A votação ocupa agora todo o ecrã, e o separador Início mostra o que há no grupo',
      body: 'Enquanto avalias, o cartão ocupa todo o ecrã: sem barra superior e '
        + 'sem navegação, apenas o jogo e a pergunta. Assim o telemóvel partilhado '
        + 'passa de mão em mão sem receios; a seta em cima à esquerda continua a '
        + 'ser a saída. O separador Início de um grupo mostra também uma '
        + 'pré-visualização de Regal, Pokale e Chronik: algumas capas com o '
        + 'número, os três primeiros da classificação e quantas sessões '
        + 'houve. Abaixo, «Nicht im Regal» reúne Aussortiert, Durchgespielt, '
        + 'Wunschliste e Könnte euch gefallen.',
    },
    fi: {
      title: 'Äänestys täyttää nyt koko ruudun, ja Aloitus-välilehti näyttää mitä porukassa on',
      body: 'Kun arvioit, kortti täyttää koko ruudun: ei yläpalkkia eikä '
        + 'navigointia, vain peli ja kysymys. Yhteistä puhelinta voi näin '
        + 'kierrättää huoletta; vasemman ylänurkan nuoli on yhä tie takaisin. '
        + 'Porukan Aloitus-välilehti näyttää lisäksi esikatselun Regalista, '
        + 'Pokalesta ja Chronikista: muutama kansi ja lukumäärä, kärkisijojen '
        + 'kolme kärkeä sekä montako sessiota on ollut. Sen alla „Nicht im Regal" '
        + 'kokoaa yhteen Aussortiert, Durchgespielt, Wunschliste ja Könnte euch '
        + 'gefallen.',
    },
    ko: {
      title: '투표 화면이 전체 화면으로 바뀌고, 시작 탭에서 라운드 전체를 미리 볼 수 있습니다',
      body: '평가하는 동안 카드가 화면 전체를 채웁니다. 상단 바도 내비게이션도 없이 '
        + '게임과 질문만 남으므로, 함께 쓰는 기기를 마음 놓고 건넬 수 있습니다. 왼쪽 '
        + '위 화살표는 그대로 돌아가는 길입니다. 라운드의 시작 탭에서는 Regal, '
        + 'Pokale, Chronik을 미리 볼 수도 있습니다. 표지 몇 장과 개수, 순위 상위 '
        + '3명, 그리고 지금까지의 세션 수입니다. 그 아래 „Nicht im Regal"에 '
        + 'Aussortiert, Durchgespielt, Wunschliste, Könnte euch gefallen이 함께 '
        + '모여 있습니다.',
    },
  },
  /*
   * Clears the bar: an account's own record ACROSS rounds did not exist before.
   * Every round computed a per-seat record on its member page, but nobody could
   * see the sum — a player in three rounds had three unconnected records — and
   * the account's own profile could not be opened from anywhere in the UI at
   * all. So this is a screen a user genuinely could not reach, with a number
   * nothing in the app could answer.
   */
  {
    revision: '2026-09-15',
    kind: 'new',
    de: {
      title: 'Dein eigenes Profil, mit deiner Bilanz über alle Runden',
      body: 'Über „Mein Profil" im Konto-Menü kommst du jetzt auf deine eigene '
        + 'Profilseite. Dort steht deine Bilanz über alle Runden zusammen, eigene '
        + 'wie geteilte: Sessions, Siege, Siegquote, deine '
        + 'durchschnittliche Wertung, dein Lieblingsspiel und dein stärkstes '
        + 'Spiel — ein Spiel, das in mehreren Runden im Regal steht, zählt dabei '
        + 'als eins. Darunter siehst du deine eigenen Aktivitäten. Befreundete '
        + 'Konten sehen dieselbe Bilanz; im Konto lässt sich das mit einem '
        + 'Schalter abstellen. Rundennamen, Mitspielende und einzelne Sessions '
        + 'gibt das Profil nie preis.',
    },
    en: {
      title: 'Your own profile, with your record across every round',
      body: 'Your account menu now has „My profile", which opens your own profile '
        + 'page. It carries your record across all your rounds, your own and '
        + 'shared ones alike: sessions, wins, win rate, your average '
        + 'rating, your favourite game and your strongest game — a game on the '
        + 'shelf in several rounds counts once. Your own activity is listed '
        + 'below it. Accepted friends see the same record; a switch in your '
        + 'account settings turns that off. The profile never reveals round '
        + 'names, fellow players or individual sessions.',
    },
    es: {
      title: 'Tu propio perfil, con tu balance de todos los grupos',
      body: 'El menú de tu cuenta tiene ahora «Mi perfil», que abre tu propia '
        + 'página de perfil. Allí está tu balance de todos tus grupos, propios y '
        + 'compartidos: sesiones, victorias, porcentaje de victorias, '
        + 'tu valoración media, tu juego favorito y tu juego más '
        + 'fuerte: un juego que esté en la estantería de varios grupos cuenta una '
        + 'sola vez. Debajo aparece tu propia actividad. Tus amistades aceptadas '
        + 'ven el mismo balance; un interruptor en tu cuenta lo desactiva. El '
        + 'perfil nunca revela nombres de grupos, otros jugadores ni sesiones '
        + 'concretas.',
    },
    fr: {
      title: 'Ton propre profil, avec ton bilan sur tous les groupes',
      body: 'Le menu de ton compte propose désormais « Mon profil », qui ouvre ta '
        + 'propre page de profil. On y trouve ton bilan sur tous tes groupes, les '
        + 'tiens comme ceux partagés : sessions, victoires, taux de victoires, '
        + 'ta note moyenne, ton jeu préféré et ton jeu le plus '
        + 'fort — un jeu présent dans l\'étagère de plusieurs groupes ne compte '
        + 'qu\'une fois. Ton activité est listée en dessous. Tes amis acceptés '
        + 'voient le même bilan ; un interrupteur dans ton compte le désactive. Le '
        + 'profil ne révèle jamais les noms des groupes, les autres joueurs ni les '
        + 'sessions individuelles.',
    },
    it: {
      title: 'Il tuo profilo, con il tuo bilancio su tutti i gruppi',
      body: 'Nel menu del tuo account trovi ora «Il mio profilo», che apre la tua '
        + 'pagina di profilo. Lì c\'è il tuo bilancio su tutti i tuoi gruppi, i '
        + 'tuoi e quelli condivisi: sessioni, vittorie, percentuale di vittorie, '
        + 'la tua valutazione media, il tuo gioco preferito e '
        + 'il tuo gioco più forte — un gioco presente nello scaffale di più gruppi '
        + 'conta una volta sola. Sotto trovi le tue attività. Le amicizie accettate '
        + 'vedono lo stesso bilancio; un interruttore nell\'account lo disattiva. '
        + 'Il profilo non rivela mai i nomi dei gruppi, gli altri giocatori o le '
        + 'singole sessioni.',
    },
    nl: {
      title: 'Je eigen profiel, met je balans over alle groepen',
      body: 'In je accountmenu staat nu „Mijn profiel", dat je eigen profielpagina '
        + 'opent. Daar staat je balans over al je groepen, eigen en gedeelde: '
        + 'sessies, overwinningen, winstpercentage, je gemiddelde '
        + 'waardering, je lievelingsspel en je sterkste spel — een spel dat in '
        + 'meerdere groepen in de kast staat, telt één keer. Daaronder staat je '
        + 'eigen activiteit. Geaccepteerde vrienden zien dezelfde balans; een '
        + 'schakelaar in je account zet dat uit. Het profiel geeft nooit '
        + 'groepsnamen, medespelers of afzonderlijke sessies prijs.',
    },
    pt: {
      title: 'O teu próprio perfil, com o teu balanço de todos os grupos',
      body: 'O menu da tua conta passa a ter «O meu perfil», que abre a tua própria '
        + 'página de perfil. Aí está o teu balanço de todos os teus grupos, '
        + 'próprios e partilhados: sessões, vitórias, taxa de vitórias, '
        + 'de vitórias, a tua avaliação média, o teu jogo preferido e o teu jogo '
        + 'mais forte — um jogo que esteja na estante de vários grupos conta uma '
        + 'vez. Por baixo aparece a tua própria atividade. As amizades aceites '
        + 'veem o mesmo balanço; um interruptor na tua conta desliga isso. O perfil '
        + 'nunca revela nomes de grupos, outros jogadores ou sessões individuais.',
    },
    fi: {
      title: 'Oma profiilisi ja tilastosi kaikista ryhmistä',
      body: 'Tilivalikossa on nyt „Oma profiili", josta avautuu oma profiilisivusi. '
        + 'Siinä näkyy tilastosi kaikista ryhmistäsi, omista ja jaetuista: sessiot, '
        + 'voitot, voittoprosentti, keskimääräinen arviosi, '
        + 'lempipelisi ja vahvin pelisi — useamman ryhmän hyllyssä oleva peli '
        + 'lasketaan kerran. Alla näkyy oma toimintasi. Hyväksytyt kaverit näkevät '
        + 'saman tilaston; tilin asetuksista sen voi kytkeä pois. Profiili ei '
        + 'koskaan paljasta ryhmien nimiä, muita pelaajia eikä yksittäisiä '
        + 'sessioita.',
    },
    ko: {
      title: '모든 모임을 합친 전적을 담은 내 프로필',
      body: '계정 메뉴에 „내 프로필"이 추가되어 내 프로필 페이지를 열 수 있습니다. '
        + '내 모임과 공유받은 모임을 모두 합친 전적이 표시됩니다: 세션, 승리, 승률, '
        + '내가 준 평균 평점, 좋아하는 게임, 가장 강한 게임 — 여러 모임의 '
        + '선반에 있는 같은 게임은 하나로 셉니다. 그 아래에는 내 활동이 나옵니다. '
        + '수락된 친구도 같은 전적을 볼 수 있으며, 계정 설정의 스위치로 끌 수 '
        + '있습니다. 프로필은 모임 이름, 함께 플레이한 사람, 개별 세션을 절대 '
        + '드러내지 않습니다.',
    },
  },
  /*
   * Clears the bar: until now a round's member list could only ever GROW. There
   * was no way to remove anybody, and that was not an oversight — votes are
   * stored per member id and every game's score is recomputed from them, so a
   * delete would have rewritten the group's own history. So this is a capability
   * a round genuinely did not have, reported by a user who wanted exactly it.
   */
  {
    revision: '2026-09-13',
    kind: 'new',
    de: {
      title: 'Mitglieder aus der Runde entfernen',
      body: 'Gruppen verändern sich, und bisher konnte die Mitgliederliste einer '
        + 'Runde nur wachsen. Jetzt lässt sich ein Mitglied auf seiner eigenen '
        + 'Seite aus der Runde entfernen. Die Person verschwindet aus '
        + 'der Sitzliste, den Teams, den Wertungen und den Pokalen; alles, was sie '
        + 'jemals abgestimmt und gewonnen hat, bleibt unverändert stehen, und '
        + 'kein Spiel ändert dadurch seinen Spielwirbel-Score. Wieder aufnehmen '
        + 'geht jederzeit. Wenn ein Platz nur aus Versehen entstanden ist und noch '
        + 'gar nichts daran hängt, lässt er sich stattdessen ganz löschen.',
    },
    en: {
      title: 'Removing a member from a round',
      body: 'Groups change, and until now a round\'s member list could only grow. '
        + 'You can now remove a member from the round, on their own page. '
        + 'They leave the seating list, the teams, the standings '
        + 'and the trophies; everything they ever voted on and won stays exactly '
        + 'as it was, and no game\'s Spielwirbel-Score moves because of it. '
        + 'Bringing them back is one tap. A seat that was created by mistake and '
        + 'has nothing attached to it yet can simply be deleted instead.',
    },
    es: {
      title: 'Quitar a un miembro del grupo',
      body: 'Los grupos cambian y, hasta ahora, la lista de miembros solo podía crecer. Ahora '
        + 'puedes quitar a un miembro del grupo desde su propia página. La persona '
        + 'desaparece de '
        + 'la lista de asientos, de los equipos, de las clasificaciones y de los '
        + 'Trofeos; todo lo '
        + 'que haya votado y ganado alguna vez queda exactamente como estaba, y ninguna '
        + 'Puntuación Spielwirbel cambia por ello. Volver a incorporarla es '
        + 'cuestión de un toque. '
        + 'Si un asiento se creó por error y todavía no tiene nada asociado, puedes'
        + ' borrarlo del '
        + 'todo en su lugar.',
    },
    fr: {
      title: 'Retirer un membre du groupe',
      body: 'Les groupes évoluent, et jusqu’ici la liste des membres ne pouvait que s’allonger. '
        + 'Vous pouvez désormais retirer un membre du groupe depuis sa propre page.'
        + ' La personne '
        + 'disparaît de la liste des places, des équipes, des classements et des '
        + 'Trophées ; tout '
        + 'ce qu’elle a voté et gagné reste exactement en l’état, et aucun Score '
        + 'Spielwirbel ne '
        + 'bouge pour autant. La réintégrer ne prend qu’une touche. Si une place a '
        + 'été créée par '
        + 'erreur et que rien n’y est encore rattaché, vous pouvez tout simplement '
        + 'la supprimer.',
    },
    it: {
      title: 'Rimuovere un membro dal gruppo',
      body: 'I gruppi cambiano e finora l’elenco dei membri poteva soltanto crescere. Ora puoi '
        + 'rimuovere un membro dal gruppo dalla sua stessa pagina. La persona sparisce '
        + 'dall’elenco dei posti, dalle squadre, dalle classifiche e dai Trofei; '
        + 'tutto ciò che ha '
        + 'votato e vinto resta esattamente com’era, e nessun Punteggio Spielwirbel'
        + ' si sposta per '
        + 'questo. Riaccoglierla è questione di un tocco. Se un posto è nato per '
        + 'sbaglio e non ha '
        + 'ancora nulla collegato, puoi semplicemente eliminarlo.',
    },
    nl: {
      title: 'Een lid uit de groep verwijderen',
      body: 'Groepen veranderen, en tot nu toe kon de ledenlijst alleen maar groeien. Je kunt een '
        + 'lid nu vanaf zijn eigen pagina uit de groep verwijderen. De persoon '
        + 'verdwijnt uit de '
        + 'zitplaatsen, de teams, de standen en de Trofeeën; alles waarop diegene '
        + 'ooit heeft '
        + 'gestemd en wat diegene heeft gewonnen blijft precies zoals het was, en '
        + 'geen enkele '
        + 'Spielwirbel-score verandert erdoor. Weer opnemen kan altijd. Is een plek'
        + ' per ongeluk '
        + 'ontstaan en hangt er nog niets aan, dan kun je die in plaats daarvan helemaal '
        + 'verwijderen.',
    },
    pt: {
      title: 'Remover um membro do grupo',
      body: 'Os grupos mudam e, até agora, a lista de membros só podia crescer. Agora dá para '
        + 'remover um membro do grupo na página dele. A pessoa sai da lista de '
        + 'lugares, das '
        + 'equipes, das classificações e dos Troféus; tudo em que ela já votou e '
        + 'tudo que ganhou '
        + 'continua exatamente como estava, e nenhuma Pontuação Spielwirbel muda '
        + 'por causa disso. '
        + 'Trazer de volta é um toque. Se um lugar foi criado por engano e ainda '
        + 'não tem nada '
        + 'ligado a ele, dá para simplesmente excluí-lo.',
    },
    fi: {
      title: 'Jäsenen poistaminen porukasta',
      body: 'Porukat muuttuvat, ja tähän asti jäsenlista pystyi vain kasvamaan. Nyt voit poistaa '
        + 'jäsenen porukasta hänen omalta sivultaan. Henkilö katoaa paikkalistalta,'
        + ' joukkueista, '
        + 'tuloksista ja Palkinnoista; kaikki, mitä hän on joskus äänestänyt ja '
        + 'voittanut, jää '
        + 'täsmälleen ennalleen, eivätkä minkään pelin Spielwirbel-pisteet muutu '
        + 'siitä. Takaisin '
        + 'ottaminen onnistuu milloin tahansa. Jos paikka on syntynyt vahingossa '
        + 'eikä siihen '
        + 'liity vielä mitään, sen voi sen sijaan poistaa kokonaan.',
    },
    ko: {
      title: '모임에서 멤버 내보내기',
      body: '모임은 변하기 마련인데, 지금까지 멤버 목록은 늘어나기만 했습니다. 이제 멤버 본인의 페이지에서 그 멤버를 모임에서 내보낼 수 있습니다. 해당 인물은 자리 '
        + '목록, 팀, 순위, 트로피에서 사라지지만, 그동안 투표하고 우승한 기록은 그대로 남고 어떤 게임의 Spielwirbel 점수도 이'
        + ' 때문에 바뀌지 않습니다. '
        + '다시 받아들이는 것도 언제든 가능합니다. 실수로 만든 자리에 아직 아무것도 연결되어 있지 않다면, 대신 완전히 삭제할 수 있습니다.',
    },
  },
  /*
   * Clears the bar: recording who owns a box is something a round could not do
   * at all, and it changes what a draw produces rather than how a screen looks —
   * the group stops being offered a game nobody at the table can bring. The bar
   * is the owned-expansions one (#653): a new fact about a game, with a new
   * consequence for the evening.
   *
   * #1002 added the „ohne Regal" exception to the SAME entry, three days on,
   * without bumping the revision — the #851 move one step further. It does widen
   * the capability rather than merely correcting a location, so this is a
   * judgement: a second dot for a refinement of the feature the reader was dotted
   * about on Monday spends the attention the terms notice needs (§11), and the
   * entry would then be incomplete either way. One sentence, no dot.
   */
  {
    revision: '2026-09-08',
    kind: 'new',
    de: {
      title: 'Wem gehört das Spiel?',
      body: 'Beim Anlegen eines Spiels, beim Übernehmen von BoardGameGeek und auf '
        + 'der Spielseite lässt sich jetzt eintragen, welchen Mitgliedern das Spiel '
        + 'gehört. Wer eingetragen ist, wird beim nächsten Spiel gleich wieder '
        + 'vorgeschlagen. Beim Auslosen zählt das dann: Spiele, deren Besitzer '
        + 'heute nicht mitspielen, kommen gar nicht erst in den Topf — und die '
        + 'Übersicht sagt, wie viele deshalb fehlen. Spiele ohne Eintrag bleiben '
        + 'wie bisher immer dabei, es ändert sich also nichts, solange niemand '
        + 'etwas einträgt. Wer mitspielt, aber seine Spiele nicht dabei hat, kann '
        + 'das beim Start der Session eintragen — dann bleiben nur seine Spiele '
        + 'heute außen vor, alles andere ändert sich nicht. Im Ergebnis steht am '
        + 'Ende, wer die Schachtel mitbringt.',
    },
    en: {
      title: 'Who owns this game?',
      body: 'When you add a game, import from BoardGameGeek, or open a game\'s '
        + 'page, you can now record which members own it — and whoever you picked '
        + 'last time is suggested again. It counts at draw time: a game whose '
        + 'owners are not playing tonight never reaches the pot, and the setup '
        + 'screen says how many are missing for that reason. Games with no owners '
        + 'recorded stay in, exactly as before, so nothing changes until somebody '
        + 'fills one in. If someone is playing but did not bring their games, you '
        + 'can say so when you set the session up — only their boxes sit out today, '
        + 'and nothing else about their seat changes. The results screen then names '
        + 'who is bringing the box.',
    },
    es: {
      title: '¿De quién es el juego?',
      body: 'Al añadir un juego, al importarlo de BoardGameGeek y en la página del juego ahora '
        + 'puedes anotar a qué miembros pertenece — y quien anotaste la última vez '
        + 'se vuelve a '
        + 'sugerir. Eso cuenta en el sorteo: un juego cuyos dueños no juegan hoy ni'
        + ' siquiera '
        + 'entra en el bombo, y la pantalla de preparación dice cuántos faltan por '
        + 'ese motivo. '
        + 'Los juegos sin dueño anotado siguen entrando siempre, igual que antes, '
        + 'así que nada '
        + 'cambia mientras nadie anote nada. Quien juegue pero no haya traído sus '
        + 'juegos puede '
        + 'indicarlo al empezar la Session — entonces solo sus cajas se quedan '
        + 'fuera hoy y nada '
        + 'más cambia en su sitio. Al final, el resultado dice quién trae la caja.',
    },
    fr: {
      title: 'À qui appartient ce jeu ?',
      body: 'En ajoutant un jeu, en le reprenant de BoardGameGeek et sur la page du jeu, vous '
        + 'pouvez maintenant noter à quels membres il appartient — et la personne '
        + 'notée la '
        + 'dernière fois est à nouveau proposée. Cela compte au tirage : un jeu dont les '
        + 'propriétaires ne jouent pas ce soir n’entre même pas dans le pot, et '
        + 'l’écran de '
        + 'préparation indique combien manquent pour cette raison. Les jeux sans '
        + 'propriétaire '
        + 'noté restent toujours de la partie, exactement comme avant : rien ne '
        + 'change tant que '
        + 'personne ne renseigne quoi que ce soit. Qui joue mais n’a pas apporté '
        + 'ses jeux peut le '
        + 'signaler au lancement de la Session — seules ses boîtes restent alors de côté '
        + 'aujourd’hui, et rien d’autre ne change à sa place. Le résultat indique '
        + 'enfin qui '
        + 'apporte la boîte.',
    },
    it: {
      title: 'Di chi è questo gioco?',
      body: 'Quando aggiungi un gioco, quando lo importi da BoardGameGeek e nella pagina del gioco '
        + 'puoi ora annotare a quali membri appartiene — e chi hai indicato '
        + 'l’ultima volta viene '
        + 'riproposto. Al sorteggio questo conta: un gioco i cui proprietari '
        + 'stasera non giocano '
        + 'non finisce nemmeno nel calderone, e la schermata di preparazione dice '
        + 'quanti mancano '
        + 'per questo motivo. I giochi senza proprietario indicato restano sempre '
        + 'in gioco, '
        + 'esattamente come prima: non cambia nulla finché nessuno annota qualcosa.'
        + ' Chi gioca ma '
        + 'non ha portato i suoi giochi può dirlo all’avvio della Session — solo le'
        + ' sue scatole '
        + 'restano fuori per oggi, e nulla altro cambia al suo posto. Alla fine il '
        + 'risultato dice '
        + 'chi porta la scatola.',
    },
    nl: {
      title: 'Van wie is dit spel?',
      body: 'Bij het toevoegen van een spel, bij het overnemen uit BoardGameGeek en op de '
        + 'spelpagina kun je nu vastleggen van welke leden het spel is — en wie je '
        + 'de vorige keer '
        + 'koos, wordt meteen weer voorgesteld. Bij het loten telt dat mee: een '
        + 'spel waarvan de '
        + 'eigenaars vanavond niet meespelen komt niet eens in de pot, en het '
        + 'startscherm zegt '
        + 'hoeveel er om die reden afvallen. Spellen zonder eigenaar blijven altijd'
        + ' meedoen, '
        + 'precies als voorheen, dus er verandert niets zolang niemand iets invult.'
        + ' Wie meespeelt '
        + 'maar zijn spellen niet bij zich heeft, kan dat bij de start van de '
        + 'Session aangeven — '
        + 'dan blijven alleen zijn dozen vandaag buiten beeld en verandert er '
        + 'verder niets aan '
        + 'zijn plek. In het resultaat staat uiteindelijk wie de doos meeneemt.',
    },
    pt: {
      title: 'De quem é este jogo?',
      body: 'Ao adicionar um jogo, ao importar do BoardGameGeek e na página do jogo agora dá para '
        + 'registrar a quais membros ele pertence — e quem você escolheu da última '
        + 'vez é sugerido '
        + 'de novo. Isso conta no sorteio: um jogo cujos donos não jogam hoje nem '
        + 'chega ao '
        + 'caldeirão, e a tela de preparação diz quantos faltam por esse motivo. '
        + 'Jogos sem dono '
        + 'registrado continuam entrando sempre, como antes, então nada muda '
        + 'enquanto ninguém '
        + 'preencher nada. Quem joga mas não trouxe seus jogos pode dizer isso ao '
        + 'iniciar a '
        + 'Session — aí só as caixas dessa pessoa ficam de fora hoje, e nada mais '
        + 'muda no lugar '
        + 'dela. No fim, o resultado diz quem leva a caixa.',
    },
    fi: {
      title: 'Kenen peli tämä on?',
      body: 'Peliä lisätessä, BoardGameGeekistä tuotaessa ja pelin omalla sivulla voit nyt merkitä, '
        + 'keiden jäsenten peli se on — ja viimeksi merkitty ehdotetaan heti uudelleen. '
        + 'Arvonnassa sillä on merkitystä: peli, jonka omistajat eivät pelaa '
        + 'tänään, ei päädy '
        + 'edes pataan, ja aloitusnäkymä kertoo, montako jää siksi pois. Pelit, '
        + 'joille ei ole '
        + 'merkitty omistajaa, ovat aina mukana kuten ennenkin, joten mikään ei '
        + 'muutu ennen kuin '
        + 'joku merkitsee jotain. Jos joku pelaa mutta ei ole tuonut pelejään '
        + 'mukanaan, sen voi '
        + 'kertoa Sessionia aloitettaessa — silloin vain hänen laatikkonsa jäävät '
        + 'tänään sivuun '
        + 'eikä hänen paikkaansa muutu muuten mikään. Lopuksi tuloksessa lukee, kuka tuo '
        + 'laatikon.',
    },
    ko: {
      title: '이 게임은 누구 것인가요?',
      body: '게임을 추가할 때, BoardGameGeek에서 가져올 때, 그리고 게임 페이지에서 이제 어떤 멤버의 게임인지 기록할 수 있고, 지난번에 고른 사람이 다시 '
        + '제안됩니다. 추첨할 때 이 정보가 반영됩니다. 주인이 오늘 참여하지 않는 게임은 아예 후보에 들어가지 않고, 준비 화면이 그 '
        + '이유로 몇 개가 빠졌는지 알려 '
        + '줍니다. 주인을 기록하지 않은 게임은 예전처럼 항상 후보에 남으므로, 아무도 입력하지 않는 한 달라지는 것은 없습니다. 참여는 '
        + '하지만 자기 게임을 가져오지 '
        + '않았다면 Session을 시작할 때 그렇게 지정할 수 있습니다. 그러면 오늘은 그 사람의 게임만 빠지고, 자리에 관한 다른 것은 '
        + '그대로입니다. 결과 '
        + '화면에는 누가 게임을 가져오는지 표시됩니다.',
    },
  },
  /*
   * Clears the bar: until now a game could only ever live in ONE round, so a
   * group playing the same box in two rounds had to add it a second time by
   * hand — cover, player range, provider link and tags included. Copying is
   * something a person could not do at all before, which is the level this list
   * is for (#916).
   */
  {
    revision: '2026-09-05',
    kind: 'improved',
    de: {
      title: 'Spiele in eine andere Runde kopieren',
      body: 'Ein Spiel kann jetzt in mehreren Runden stehen. In den '
        + 'Einstellungen einer Runde könnt ihr Spiele wie bisher verschieben — '
        + 'oder neuerdings kopieren: Das Spiel bleibt hier, wo es ist, und '
        + 'landet zusätzlich im Regal der anderen Runde, mit Cover, '
        + 'Spieleranzahl, Link und Tags. Bewertungen und Sessions bleiben dabei '
        + 'bei der Runde, in der ihr gespielt habt. Spiele, die es dort schon '
        + 'gibt, sind vorher abgewählt, damit nichts doppelt im Regal steht.',
    },
    en: {
      title: 'Copy games into another round',
      body: 'A game can now sit in more than one round. In a round\'s settings '
        + 'you can move games as before — or now copy them instead: the game '
        + 'stays where it is and also lands on the other round\'s shelf, with '
        + 'its cover, player count, link and tags. Ratings and sessions stay '
        + 'with the round you actually played in. Games the other round already '
        + 'has are unticked beforehand, so nothing ends up on the shelf twice.',
    },
    es: {
      title: 'Copiar juegos a otro grupo',
      body: 'Un juego ya puede estar en varios grupos. En los Ajustes de un grupo podéis mover '
        + 'juegos como hasta ahora — o, desde ahora, copiarlos: el juego se queda '
        + 'donde está y '
        + 'además aparece en la Estantería del otro grupo, con portada, número de '
        + 'jugadores, '
        + 'enlace y etiquetas. Las valoraciones y las Sessions se quedan con el '
        + 'grupo en el que '
        + 'realmente jugasteis. Los juegos que el otro grupo ya tiene vienen '
        + 'desmarcados de '
        + 'antemano, para que nada acabe dos veces en la estantería.',
    },
    fr: {
      title: 'Copier des jeux vers un autre groupe',
      body: 'Un jeu peut désormais figurer dans plusieurs groupes. Dans les Réglages d’un groupe, '
        + 'vous pouvez déplacer des jeux comme avant — ou maintenant les copier : '
        + 'le jeu reste où '
        + 'il est et arrive en plus dans l’Étagère de l’autre groupe, avec sa '
        + 'jaquette, son '
        + 'nombre de joueurs, son lien et ses étiquettes. Les évaluations et les '
        + 'Sessions restent '
        + 'attachées au groupe où vous avez réellement joué. Les jeux que l’autre '
        + 'groupe possède '
        + 'déjà sont décochés au préalable, pour que rien ne se retrouve deux fois dans '
        + 'l’étagère.',
    },
    it: {
      title: 'Copiare giochi in un altro gruppo',
      body: 'Un gioco può ora stare in più gruppi. Nelle Impostazioni di un gruppo potete spostare '
        + 'i giochi come sempre — oppure, da ora, copiarli: il gioco resta dov’è e '
        + 'finisce anche '
        + 'nello Scaffale dell’altro gruppo, con copertina, numero di giocatori, '
        + 'link e tag. '
        + 'Valutazioni e Session restano al gruppo in cui avete davvero giocato. I '
        + 'giochi che '
        + 'l’altro gruppo ha già sono deselezionati in partenza, così nulla finisce'
        + ' due volte '
        + 'sullo scaffale.',
    },
    nl: {
      title: 'Spellen naar een andere groep kopiëren',
      body: 'Een spel kan nu in meerdere groepen staan. In de Instellingen van een groep kunnen '
        + 'jullie spellen verplaatsen zoals voorheen — of voortaan kopiëren: het '
        + 'spel blijft waar '
        + 'het is en komt er bovendien bij in de Kast van de andere groep, met cover, '
        + 'spelersaantal, link en tags. Beoordelingen en Sessions blijven bij de '
        + 'groep waarin '
        + 'jullie echt gespeeld hebben. Spellen die de andere groep al heeft, staan'
        + ' vooraf '
        + 'uitgevinkt, zodat er niets dubbel in de kast belandt.',
    },
    pt: {
      title: 'Copiar jogos para outro grupo',
      body: 'Um jogo agora pode estar em mais de um grupo. Nas Configurações de um grupo vocês '
        + 'podem mover jogos como antes — ou, a partir de agora, copiá-los: o jogo '
        + 'continua onde '
        + 'está e também vai parar na Estante do outro grupo, com capa, número de '
        + 'jogadores, link '
        + 'e tags. Avaliações e Sessions ficam com o grupo em que vocês realmente '
        + 'jogaram. Os '
        + 'jogos que o outro grupo já tem vêm desmarcados de antemão, para que nada'
        + ' acabe duas '
        + 'vezes na estante.',
    },
    fi: {
      title: 'Pelien kopiointi toiseen porukkaan',
      body: 'Peli voi nyt olla useammassa porukassa. Porukan Asetuksissa voitte siirtää pelejä '
        + 'kuten ennenkin — tai uutena kopioida ne: peli jää paikalleen ja päätyy '
        + 'lisäksi toisen '
        + 'porukan Hyllyyn kansikuvineen, pelaajamäärineen, linkkeineen ja '
        + 'tunnisteineen. Arviot '
        + 'ja Sessionit jäävät sille porukalle, jossa oikeasti pelasitte. Pelit, '
        + 'jotka toisella '
        + 'porukalla jo on, ovat valmiiksi valitsematta, jottei mikään päädy '
        + 'hyllyyn kahdesti.',
    },
    ko: {
      title: '다른 모임으로 게임 복사하기',
      body: '이제 한 게임이 여러 모임에 있을 수 있습니다. 모임 설정에서 예전처럼 게임을 옮길 수도 있고, 새로 추가된 복사를 쓸 수도 있습니다. 복사하면 게임은 '
        + '원래 자리에 그대로 남고 다른 모임의 선반에도 표지, 인원수, 링크, 태그와 함께 올라갑니다. 평가와 Session은 실제로 '
        + '플레이한 모임에 그대로 '
        + '남습니다. 상대 모임이 이미 가지고 있는 게임은 미리 선택 해제되어 있어, 같은 게임이 선반에 두 번 올라가지 않습니다.',
    },
  },
  /*
   * A judgement call, decided WITH the operator (#893) rather than by the bar
   * alone. Strictly this is not a new capability — ratings already existed —
   * and on that reading it does not qualify. What tipped it is the failure mode
   * running the other way: the number every user has learned to read changes
   * value and name overnight on every screen at once. Unannounced, that reads
   * as the app having broken rather than improved, and the ⓘ sheet only reaches
   * somebody who already went looking for an explanation.
   *
   * Note what the body does NOT do: print the curve, or promise a formula. The
   * six values are explicitly tunable, so an entry quoting them would be wrong
   * the first time anybody retunes — and a group does not need the arithmetic.
   */
  {
    revision: '2026-09-04',
    kind: 'improved',
    de: {
      title: 'Der Spielwirbel-Score löst den Ø ab',
      body: 'Die Bewertung eines Spiels ist jetzt mehr als der Durchschnitt: '
        + 'Wenn jemand ein Spiel gar nicht spielen möchte, zählt das schwerer '
        + 'als eine gute Bewertung von jemand anderem — damit am Ende gespielt '
        + 'wird, worauf alle Lust haben. Weicht der Score vom Durchschnitt '
        + 'ab, steht daneben, warum. Ein Spiel mit erst wenigen Bewertungen '
        + 'wird dabei vorsichtiger eingeschätzt, und ein Spiel, das ihr immer '
        + 'wieder auf den Tisch legt, etwas besser.',
    },
    en: {
      title: 'The Spielwirbel score replaces the Ø',
      body: 'A game\'s rating is now more than the average: if somebody does '
        + 'not want to play a game at all, that counts for more than a good '
        + 'rating from somebody else — so that what you end up playing is '
        + 'something everybody is up for. Where the score differs from the '
        + 'average, it says why right beside it. A game with only a few '
        + 'ratings so far is judged more cautiously, and a game you keep '
        + 'putting on the table a little more favourably.',
    },
    es: {
      title: 'La Puntuación Spielwirbel sustituye a la media',
      body: 'La valoración de un juego es ahora algo más que la media: si alguien no quiere jugar a '
        + 'un juego en absoluto, eso pesa más que una buena valoración de otra '
        + 'persona — para que '
        + 'al final se juegue a algo que apetece a todos. Cuando la puntuación se '
        + 'aparta de la '
        + 'media, justo al lado dice por qué. Un juego con pocas valoraciones '
        + 'todavía se juzga '
        + 'con más prudencia, y un juego que ponéis sobre la mesa una y otra vez, '
        + 'algo mejor.',
    },
    fr: {
      title: 'Le Score Spielwirbel remplace la moyenne',
      body: 'L’évaluation d’un jeu est maintenant plus qu’une moyenne : si quelqu’un ne veut pas du '
        + 'tout jouer à un jeu, cela pèse davantage qu’une bonne note de quelqu’un '
        + 'd’autre — pour '
        + 'qu’au bout du compte, on joue à ce dont tout le monde a envie. Quand le '
        + 'score s’écarte '
        + 'de la moyenne, la raison est indiquée juste à côté. Un jeu qui n’a '
        + 'encore que peu '
        + 'd’évaluations est jugé avec plus de prudence, et un jeu que vous '
        + 'remettez sans cesse '
        + 'sur la table, un peu plus favorablement.',
    },
    it: {
      title: 'Il Punteggio Spielwirbel sostituisce la media',
      body: 'La valutazione di un gioco è ora più della media: se qualcuno non vuole proprio '
        + 'giocare a un gioco, questo pesa più di un buon voto di qualcun altro — '
        + 'così alla fine '
        + 'si gioca a ciò che va bene a tutti. Quando il punteggio si discosta '
        + 'dalla media, '
        + 'accanto c’è scritto perché. Un gioco con ancora poche valutazioni viene '
        + 'giudicato con '
        + 'più cautela, e un gioco che rimettete in tavola di continuo un po’ più '
        + 'favorevolmente.',
    },
    nl: {
      title: 'De Spielwirbel-score vervangt het gemiddelde',
      body: 'De beoordeling van een spel is nu meer dan het gemiddelde: als iemand een spel '
        + 'helemaal niet wil spelen, weegt dat zwaarder dan een goede beoordeling '
        + 'van iemand '
        + 'anders — zodat er uiteindelijk iets gespeeld wordt waar iedereen zin in '
        + 'heeft. Wijkt '
        + 'de score af van het gemiddelde, dan staat er direct naast waarom. Een '
        + 'spel met nog '
        + 'maar weinig beoordelingen wordt voorzichtiger ingeschat, en een spel dat'
        + ' jullie steeds '
        + 'weer op tafel leggen iets gunstiger.',
    },
    pt: {
      title: 'A Pontuação Spielwirbel substitui a média',
      body: 'A avaliação de um jogo agora é mais do que a média: se alguém não quer jogar um jogo '
        + 'de jeito nenhum, isso pesa mais do que uma boa nota de outra pessoa — '
        + 'para que no fim '
        + 'se jogue algo que agrada a todos. Quando a pontuação se afasta da média,'
        + ' logo ao lado '
        + 'está o motivo. Um jogo com poucas avaliações ainda é julgado com mais '
        + 'cautela, e um '
        + 'jogo que vocês colocam na mesa sempre de novo, um pouco melhor.',
    },
    fi: {
      title: 'Spielwirbel-pisteet korvaavat keskiarvon',
      body: 'Pelin arvio on nyt enemmän kuin keskiarvo: jos joku ei halua pelata peliä lainkaan, se '
        + 'painaa enemmän kuin jonkun toisen hyvä arvio — jotta lopulta pelataan '
        + 'sitä, mikä '
        + 'kaikkia kiinnostaa. Kun pisteet poikkeavat keskiarvosta, vieressä lukee '
        + 'miksi. Peliä, '
        + 'jolla on vasta vähän arvioita, arvioidaan varovaisemmin, ja peliä, jonka'
        + ' nostatte '
        + 'kerta toisensa jälkeen pöydälle, hieman suopeammin.',
    },
    ko: {
      title: '평균을 대신하는 Spielwirbel 점수',
      body: '게임의 평가는 이제 단순한 평균 이상입니다. 누군가 어떤 게임을 전혀 하고 싶어 하지 않는다면, 그 의사가 다른 사람의 좋은 평가보다 더 크게 반영됩니다. '
        + '결국 모두가 내키는 게임을 하게 하기 위해서입니다. 점수가 평균과 다를 때는 그 이유가 바로 옆에 표시됩니다. 아직 평가가 적은 '
        + '게임은 더 조심스럽게 '
        + '평가되고, 계속 꺼내 드는 게임은 조금 더 후하게 평가됩니다.',
    },
  },
  /*
   * Clears the bar: an account could not be recognised by anything but two
   * letters, so a picture is something a person could not do at all before —
   * the level of passkeys (#418) or the BGG import (#481).
   *
   * The EXIF line is deliberately in the body rather than left to the privacy
   * policy. It is the one thing about this feature a reader might otherwise
   * worry about, and it is a promise we keep — a phone photo's coordinates are
   * never stored (lib/avatar.js).
   */
  {
    revision: '2026-08-30',
    kind: 'new',
    de: {
      title: 'Profilbild für dein Konto',
      body: 'Du kannst deinem Konto jetzt im Kontobereich ein Bild geben. Es '
        + 'erscheint überall dort, wo dein Konto ohnehin auftaucht: auf deiner '
        + 'Profilseite, im Freundeskreis und auf deinem Sitzplatz in einer Runde. '
        + 'Ohne Bild bleibt alles wie bisher bei den Initialen. Die Metadaten der '
        + 'Bilddatei — auch der GPS-Ort von Handyfotos — entfernen wir beim '
        + 'Hochladen, und du kannst das Bild jederzeit wieder löschen.',
    },
    en: {
      title: 'A profile picture for your account',
      body: 'You can now give your account a picture from the Konto screen. It '
        + 'shows up wherever your account already does: your profile page, the '
        + 'Freundeskreis, and your seat in a round. Without one, everything stays '
        + 'as it was with your initials. We strip the image file\'s metadata on '
        + 'upload — including the GPS location phone photos carry — and you can '
        + 'remove the picture again at any time.',
    },
    es: {
      title: 'Una foto de perfil para tu cuenta',
      body: 'Ahora puedes darle una imagen a tu cuenta desde la pantalla Cuenta. Aparece allí donde '
        + 'ya aparece tu cuenta: en tu página de Perfil, en Amigos y en tu sitio '
        + 'dentro de un '
        + 'grupo. Sin imagen, todo sigue como antes con tus iniciales. Al subirla '
        + 'eliminamos los '
        + 'metadatos del archivo — también la ubicación GPS que llevan las fotos '
        + 'hechas con un '
        + 'dispositivo — y puedes borrar la imagen cuando quieras.',
    },
    fr: {
      title: 'Une photo de profil pour votre compte',
      body: 'Vous pouvez désormais donner une image à votre compte depuis l’écran Compte. Elle '
        + 'apparaît partout où votre compte apparaît déjà : sur votre page de '
        + 'Profil, dans les '
        + 'Amis et à votre place dans un groupe. Sans image, tout reste comme avant'
        + ' avec vos '
        + 'initiales. À l’envoi, nous retirons les métadonnées du fichier — y '
        + 'compris la position '
        + 'GPS que portent les photos prises avec un appareil — et vous pouvez '
        + 'supprimer l’image '
        + 'à tout moment.',
    },
    it: {
      title: 'Un’immagine del profilo per il tuo account',
      body: 'Ora puoi dare un’immagine al tuo account dalla schermata Account. Compare ovunque '
        + 'compaia già il tuo account: sulla tua pagina Profilo, negli Amici e al '
        + 'tuo posto in un '
        + 'gruppo. Senza immagine resta tutto come prima, con le tue iniziali. Al '
        + 'caricamento '
        + 'rimuoviamo i metadati del file — anche la posizione GPS che le foto '
        + 'scattate con un '
        + 'dispositivo portano con sé — e puoi cancellare l’immagine in qualsiasi '
        + 'momento.',
    },
    nl: {
      title: 'Een profielfoto voor je account',
      body: 'Je kunt je account nu vanuit het scherm Account een afbeelding geven. Die verschijnt '
        + 'overal waar je account toch al te zien is: op je Profiel-pagina, bij '
        + 'Vrienden en op je '
        + 'plek in een groep. Zonder afbeelding blijft alles zoals het was, met je '
        + 'initialen. Bij '
        + 'het uploaden verwijderen we de metadata van het bestand — ook de GPS-'
        + 'locatie die '
        + 'foto’s van een apparaat bij zich dragen — en je kunt de afbeelding '
        + 'altijd weer '
        + 'verwijderen.',
    },
    pt: {
      title: 'Uma foto de perfil para a sua conta',
      body: 'Agora você pode dar uma imagem à sua conta na tela Conta. Ela aparece em todo lugar '
        + 'onde a sua conta já aparece: na sua página de Perfil, nos Amigos e no '
        + 'seu lugar dentro '
        + 'de um grupo. Sem imagem, tudo continua como antes, com as suas iniciais.'
        + ' No envio '
        + 'removemos os metadados do arquivo — inclusive a localização GPS que '
        + 'fotos tiradas com '
        + 'um dispositivo carregam — e você pode apagar a imagem quando quiser.',
    },
    fi: {
      title: 'Profiilikuva tilillesi',
      body: 'Voit nyt antaa tilillesi kuvan Tili-näkymässä. Se näkyy kaikkialla, missä tilisi '
        + 'muutenkin näkyy: Profiili-sivullasi, Kavereissa ja omalla paikallasi '
        + 'porukassa. Ilman '
        + 'kuvaa kaikki pysyy ennallaan nimikirjaimillasi. Poistamme lähetettäessä '
        + 'kuvatiedoston '
        + 'metatiedot — myös laitteella otettujen kuvien GPS-sijainnin — ja voit '
        + 'poistaa kuvan '
        + 'milloin tahansa.',
    },
    ko: {
      title: '계정에 프로필 사진 넣기',
      body: '이제 계정 화면에서 계정에 사진을 넣을 수 있습니다. 사진은 계정이 이미 표시되는 모든 곳에 나타납니다. 프로필 페이지, 친구 목록, 그리고 모임에서의 '
        + '자리입니다. 사진이 없으면 지금처럼 이니셜이 그대로 표시됩니다. 업로드할 때 이미지 파일의 메타데이터는 제거하며, 기기로 찍은 '
        + '사진에 담긴 GPS 위치도 '
        + '함께 지웁니다. 사진은 언제든 다시 삭제할 수 있습니다.',
    },
  },
  /*
   * Clears the capability bar: the app could only ever answer "all time", so
   * „unser Juli" and „unser 2026" were questions it had no way to ask — and the
   * shareable image is a thing the group could not produce at all.
   * Says what the reader can do and where; that it is derived on demand and
   * drawn client-side is the repo's business, not theirs.
   *
   * The LOCATION was corrected by #851 (Pokale -> Chronik) without bumping the
   * revision: the entry was a day old and the capability did not change, so
   * re-lighting the dot would spend attention the terms notice needs.
   */
  {
    revision: '2026-08-29',
    kind: 'new',
    de: {
      title: 'Rückblick auf einen Monat oder ein Jahr',
      body: 'In der Chronik könnt ihr jetzt einen einzelnen Monat oder ein ganzes '
        + 'Jahr auswählen: wie viele Sessions es waren, welche Spiele auf dem Tisch '
        + 'lagen, was am häufigsten gespielt und am besten bewertet wurde, und was in '
        + 'der Zeit ins Regal kam oder es verlassen hat. „Teilen" macht daraus ein '
        + 'Bild für den Gruppenchat.',
    },
    en: {
      title: 'Look back on a month or a year',
      body: 'In the Chronik you can now pick a single month or a whole year: how '
        + 'many sessions there were, which games made it to the table, what you played '
        + 'most and rated best, and what joined or left the shelf in that time. '
        + '"Share" turns it into an image for the group chat.',
    },
    es: {
      title: 'Un repaso a un mes o a un año',
      body: 'En el Historial ahora podéis elegir un solo mes o un año entero: cuántas Sessions '
        + 'hubo, qué juegos llegaron a la mesa, a qué se jugó más y qué se valoró '
        + 'mejor, y qué '
        + 'entró en la estantería o salió de ella en ese tiempo. «Compartir» lo '
        + 'convierte en una '
        + 'imagen para el chat del grupo.',
    },
    fr: {
      title: 'Un bilan sur un mois ou une année',
      body: 'Dans l’Historique, vous pouvez maintenant choisir un mois précis ou une année entière '
        + ': combien de Sessions il y a eu, quels jeux sont arrivés sur la table, à'
        + ' quoi vous '
        + 'avez le plus joué et ce que vous avez le mieux noté, et ce qui a rejoint'
        + ' l’étagère ou '
        + 'l’a quittée pendant cette période. « Partager » en fait une image pour '
        + 'la discussion '
        + 'de groupe.',
    },
    it: {
      title: 'Uno sguardo indietro su un mese o un anno',
      body: 'Nella Cronologia potete ora scegliere un singolo mese o un anno intero: quante Session '
        + 'ci sono state, quali giochi sono finiti in tavola, a cosa avete giocato '
        + 'di più e cosa '
        + 'avete valutato meglio, e cosa è arrivato sullo scaffale o l’ha lasciato '
        + 'in quel '
        + 'periodo. «Condividi» ne fa un’immagine per la chat di gruppo.',
    },
    nl: {
      title: 'Terugblik op een maand of een jaar',
      body: 'In de Geschiedenis kunnen jullie nu één maand of een heel jaar kiezen: hoeveel '
        + 'Sessions het waren, welke spellen op tafel lagen, wat het vaakst '
        + 'gespeeld en het best '
        + 'beoordeeld werd, en wat er in die tijd in de kast kwam of eruit '
        + 'verdween. „Delen" '
        + 'maakt er een afbeelding van voor de groepschat.',
    },
    pt: {
      title: 'Uma retrospectiva de um mês ou de um ano',
      body: 'No Histórico vocês agora podem escolher um único mês ou um ano inteiro: quantas '
        + 'Sessions houve, quais jogos foram parar na mesa, o que foi mais jogado e'
        + ' melhor '
        + 'avaliado, e o que entrou na estante ou saiu dela nesse período. '
        + '«Compartilhar» '
        + 'transforma isso em uma imagem para o chat do grupo.',
    },
    fi: {
      title: 'Katsaus kuukauteen tai vuoteen',
      body: 'Historiassa voitte nyt valita yksittäisen kuukauden tai kokonaisen vuoden: montako '
        + 'Sessionia oli, mitkä pelit päätyivät pöydälle, mitä pelattiin eniten ja '
        + 'mikä sai '
        + 'parhaat arviot, ja mitä sinä aikana tuli hyllyyn tai lähti siitä. ”Jaa” '
        + 'tekee siitä '
        + 'kuvan ryhmächattiin.',
    },
    ko: {
      title: '한 달 또는 한 해 돌아보기',
      body: '기록 화면에서 이제 특정 한 달이나 한 해 전체를 고를 수 있습니다. Session이 몇 번이었는지, 어떤 게임이 테이블에 올랐는지, 무엇을 가장 많이 '
        + '플레이하고 무엇이 가장 좋은 평가를 받았는지, 그리고 그 기간에 무엇이 선반에 들어오고 나갔는지를 보여 줍니다. ‘공유’를 누르면'
        + ' 단체 대화방에 보낼 '
        + '이미지로 만들어 줍니다.',
    },
  },
  /*
   * The bulk-REMOVE counterpart of the BGG collection import, which is the
   * capability test this clears: the shelf could be filled in one action and
   * emptied only one game (and two steps) at a time. Says what the reader can
   * do and where; the endpoint, the co-owner gate and the retire-first
   * semantics are all the repo's business, not theirs.
   */
  {
    revision: '2026-08-28',
    kind: 'improved',
    de: {
      title: 'Regal in einem Rutsch aufräumen',
      body: 'Im Regal gibt es jetzt „Auswählen": Spiele antippen, Suche und Filter '
        + 'dabei ganz normal weiterbenutzen — „Alle auswählen" nimmt genau das, was '
        + 'gerade zu sehen ist. Die Auswahl könnt ihr in einem Schritt aussortieren '
        + 'oder endgültig löschen. Auf „Aussortiert", „Durchgespielt" und der '
        + 'Wunschliste geht dasselbe zum Löschen.',
    },
    en: {
      title: 'Tidy the whole shelf at once',
      body: 'The Regal now has a "Select" mode: tap the games you mean while the '
        + 'search and filters keep working — "Select all" takes exactly what is on '
        + 'screen. Retire the selection, or delete it for good, in one step. The '
        + 'retired, completed and wishlist screens offer the same for deleting.',
    },
    es: {
      title: 'Ordenar toda la estantería de una vez',
      body: 'La Estantería tiene ahora un modo «Seleccionar»: toca los juegos que quieras mientras '
        + 'la búsqueda y los filtros siguen funcionando — «Seleccionar todo» coge '
        + 'exactamente lo '
        + 'que hay en pantalla. Podéis retirar la selección o borrarla '
        + 'definitivamente en un solo '
        + 'paso. En Retirados, Completados y la Lista de deseos se puede hacer lo '
        + 'mismo para '
        + 'borrar.',
    },
    fr: {
      title: 'Ranger toute l’étagère d’un coup',
      body: 'L’Étagère dispose maintenant d’un mode « Sélectionner » : touchez les jeux voulus, la '
        + 'recherche et les filtres continuant de fonctionner — « Tout sélectionner'
        + ' » prend '
        + 'exactement ce qui est à l’écran. Vous pouvez retirer la sélection ou la '
        + 'supprimer '
        + 'définitivement en une seule étape. Les écrans Retirés, Terminés et la '
        + 'Liste d’envies '
        + 'proposent la même chose pour la suppression.',
    },
    it: {
      title: 'Riordinare tutto lo scaffale in una volta',
      body: 'Lo Scaffale ha ora una modalità «Seleziona»: tocca i giochi che ti interessano mentre '
        + 'ricerca e filtri continuano a funzionare — «Seleziona tutto» prende '
        + 'esattamente ciò '
        + 'che è a schermo. La selezione può essere ritirata o eliminata '
        + 'definitivamente in un '
        + 'solo passaggio. Le schermate Ritirati, Completati e la Lista dei '
        + 'desideri offrono lo '
        + 'stesso per l’eliminazione.',
    },
    nl: {
      title: 'De hele kast in één keer opruimen',
      body: 'De Kast heeft nu een modus „Selecteren": tik de spellen aan die je bedoelt terwijl '
        + 'zoeken en filters gewoon blijven werken — „Alles selecteren" pakt '
        + 'precies wat er in '
        + 'beeld staat. De selectie kunnen jullie in één stap opzijleggen of definitief '
        + 'verwijderen. Op Opzijgelegd, Uitgespeeld en de Verlanglijst kan '
        + 'hetzelfde om te '
        + 'verwijderen.',
    },
    pt: {
      title: 'Arrumar a estante inteira de uma vez',
      body: 'A Estante agora tem um modo «Selecionar»: toque nos jogos que você quer enquanto a '
        + 'busca e os filtros continuam funcionando — «Selecionar tudo» pega '
        + 'exatamente o que '
        + 'está na tela. Vocês podem aposentar a seleção ou apagá-la de vez em um '
        + 'único passo. Em '
        + 'Aposentados, Concluídos e na Lista de desejos dá para fazer o mesmo para'
        + ' apagar.',
    },
    fi: {
      title: 'Koko hyllyn siivous kerralla',
      body: 'Hyllyssä on nyt ”Valitse”-tila: napauta haluamiasi pelejä samalla kun haku ja '
        + 'suodattimet toimivat normaalisti — ”Valitse kaikki” ottaa täsmälleen '
        + 'sen, mikä on '
        + 'näkyvissä. Valinnan voi karsia tai poistaa lopullisesti yhdellä kertaa. '
        + 'Karsitut, '
        + 'Läpipelatut ja Toivelista tarjoavat saman poistamista varten.',
    },
    ko: {
      title: '선반을 한 번에 정리하기',
      body: '선반에 ‘선택’ 모드가 생겼습니다. 검색과 필터를 평소처럼 쓰면서 원하는 게임을 탭하면 되고, ‘전체 선택’은 지금 화면에 보이는 것만 정확히 집습니다. '
        + '선택한 게임은 한 번에 정리하거나 완전히 삭제할 수 있습니다. 정리한 게임, 완료한 게임, 위시리스트에서도 삭제를 같은 방식으로 '
        + '할 수 있습니다.',
    },
  },
  /*
   * A genuinely new capability — a group that could not use the session flow at
   * all can now use it — which is the bar .claude/rules/keep-readme-current.md
   * sets. Says what the reader can DO, deliberately not how the split is chosen:
   * the objective is the interesting half for the repo and the wrong half here.
   */
  {
    revision: '2026-08-21',
    kind: 'new',
    de: {
      title: 'Mehrere Tische in einer Session',
      body: 'Zu viele für ein Spiel? Setzt beim Auslosen einen Haken bei „Mehrere '
        + 'Tische". Es wird einmal gemeinsam abgestimmt, danach schlägt euch die App '
        + 'fertige Aufteilungen auf zwei, drei oder mehr Tische vor — mit Spiel und '
        + 'Sitzordnung. Ihr könnt alles noch von Hand umstellen und seht dabei sofort, '
        + 'wie zufrieden jeder Tisch ist.',
    },
    en: {
      title: 'Several tables in one session',
      body: 'Too many of you for one game? Tick "Multiple tables" when you draw. '
        + 'Everyone votes once together, and the app then proposes ready-made splits '
        + 'across two, three or more tables — game and seating included. You can move '
        + 'anyone by hand and see straight away how happy each table is.',
    },
    es: {
      title: 'Varias mesas en una Session',
      body: '¿Sois demasiados para un solo juego? Marcad «Varias mesas» al sortear. Se vota una vez '
        + 'entre todos y, a continuación, la aplicación os propone repartos ya '
        + 'hechos para dos, '
        + 'tres o más mesas — con juego y distribución de sitios incluidos. Podéis '
        + 'cambiarlo todo '
        + 'a mano y ver al instante lo contenta que está cada mesa.',
    },
    fr: {
      title: 'Plusieurs tables dans une Session',
      body: 'Trop nombreux pour un seul jeu ? Cochez « Plusieurs tables » au tirage. Tout le monde '
        + 'vote une seule fois ensemble, puis l’application vous propose des '
        + 'répartitions toutes '
        + 'prêtes sur deux, trois tables ou plus — jeu et placement compris. Vous '
        + 'pouvez tout '
        + 'réorganiser à la main et voir aussitôt à quel point chaque table est '
        + 'satisfaite.',
    },
    it: {
      title: 'Più tavoli in una Session',
      body: 'Troppi per un solo gioco? Spuntate «Più tavoli» al sorteggio. Si vota una volta sola '
        + 'tutti insieme, poi l’app vi propone suddivisioni già pronte su due, tre '
        + 'o più tavoli — '
        + 'gioco e disposizione dei posti compresi. Potete riorganizzare tutto a '
        + 'mano e vedere '
        + 'subito quanto è soddisfatto ogni tavolo.',
    },
    nl: {
      title: 'Meerdere tafels in één Session',
      body: 'Met te veel voor één spel? Zet bij het loten een vinkje bij „Meerdere tafels". Er '
        + 'wordt één keer samen gestemd, waarna de app jullie kant-en-klare '
        + 'verdelingen over '
        + 'twee, drie of meer tafels voorstelt — inclusief spel en zitindeling. '
        + 'Jullie kunnen '
        + 'alles nog met de hand omzetten en zien meteen hoe tevreden elke tafel is.',
    },
    pt: {
      title: 'Várias mesas em uma Session',
      body: 'Gente demais para um jogo só? Marquem «Várias mesas» no sorteio. Vota-se uma vez só, '
        + 'todos juntos, e depois o app propõe divisões prontas em duas, três ou '
        + 'mais mesas — com '
        + 'jogo e disposição dos lugares. Vocês podem remanejar tudo à mão e ver na'
        + ' hora o quanto '
        + 'cada mesa está satisfeita.',
    },
    fi: {
      title: 'Useampi pöytä yhdessä Sessionissa',
      body: 'Liikaa väkeä yhteen peliin? Rastittakaa arvonnassa ”Useampi pöytä”. Äänestetään kerran '
        + 'yhdessä, minkä jälkeen sovellus ehdottaa valmiita jakoja kahdelle, '
        + 'kolmelle tai '
        + 'useammalle pöydälle — peli ja istumajärjestys mukaan lukien. Voitte '
        + 'järjestää kaiken '
        + 'vielä käsin ja näette heti, kuinka tyytyväinen kukin pöytä on.',
    },
    ko: {
      title: '한 Session에 여러 테이블',
      body: '한 게임을 하기에 인원이 너무 많나요? 추첨할 때 ‘여러 테이블’에 체크하세요. 투표는 다 함께 한 번만 하고, 그다음 앱이 두 개, 세 개 또는 그 '
        + '이상의 테이블로 나눈 안을 게임과 자리 배치까지 포함해 제안합니다. 직접 손으로 옮길 수도 있고, 각 테이블의 만족도가 바로 표시됩니다.',
    },
  },
  /*
   * Deliberately says what the reader can DO and where, not how it works. The
   * mechanism (a local BGG corpus, weighted arithmetic, no AI) is the interesting
   * half for the repo and the wrong half here — and naming the scoring would
   * promise a precision a heuristic should not claim.
   */
  {
    revision: '2026-08-14',
    kind: 'new',
    de: {
      title: 'Das könnte euch auch gefallen',
      body: 'Im Regal einer Runde steht jetzt unten „Könnte euch gefallen": Spiele, '
        + 'die ihr noch nicht habt, ausgewählt nach eurem eigenen Regal und euren '
        + 'Wertungen. Jeder Vorschlag sagt dazu, warum er dabei ist — und ein Tipp '
        + 'setzt ihn auf die Wunschliste.',
    },
    en: {
      title: 'You might also like',
      body: 'A round\'s shelf now has a "You might also like" link at the bottom: '
        + 'games you do not own yet, picked from your own shelf and your own '
        + 'ratings. Every suggestion says why it is there — and one tap puts it on '
        + 'your wish list.',
    },
    es: {
      title: 'También os puede gustar',
      body: 'La Estantería de un grupo tiene ahora abajo un enlace «También os puede gustar»: '
        + 'juegos que todavía no tenéis, elegidos a partir de vuestra propia '
        + 'estantería y de '
        + 'vuestras propias valoraciones. Cada sugerencia dice por qué está ahí — y'
        + ' con un toque '
        + 'pasa a la Lista de deseos.',
    },
    fr: {
      title: 'Ça pourrait vous plaire',
      body: 'L’Étagère d’un groupe propose maintenant en bas un lien « Ça pourrait vous plaire » : '
        + 'des jeux que vous n’avez pas encore, choisis à partir de votre propre '
        + 'étagère et de '
        + 'vos propres évaluations. Chaque suggestion dit pourquoi elle est là — et'
        + ' une touche la '
        + 'place sur la Liste d’envies.',
    },
    it: {
      title: 'Potrebbe piacervi anche',
      body: 'Lo Scaffale di un gruppo ha ora in fondo un collegamento «Potrebbe piacervi anche»: '
        + 'giochi che non avete ancora, scelti in base al vostro scaffale e alle vostre '
        + 'valutazioni. Ogni proposta dice perché è lì — e un tocco la mette nella '
        + 'Lista dei '
        + 'desideri.',
    },
    nl: {
      title: 'Misschien ook iets voor jullie',
      body: 'De Kast van een groep heeft onderaan nu een link „Misschien ook iets voor jullie": '
        + 'spellen die jullie nog niet hebben, gekozen op basis van jullie eigen '
        + 'kast en jullie '
        + 'eigen beoordelingen. Elke suggestie zegt erbij waarom hij er staat — en '
        + 'één tik zet '
        + 'hem op de Verlanglijst.',
    },
    pt: {
      title: 'Você também pode gostar',
      body: 'A Estante de um grupo agora tem lá embaixo um link «Você também pode gostar»: jogos '
        + 'que vocês ainda não têm, escolhidos a partir da estante de vocês e das '
        + 'avaliações de '
        + 'vocês. Cada sugestão diz por que está ali — e um toque a coloca na Lista'
        + ' de desejos.',
    },
    fi: {
      title: 'Saattaisit pitää myös näistä',
      body: 'Porukan Hyllyn alalaidassa on nyt linkki ”Saattaisit pitää myös näistä”: pelejä, joita '
        + 'teillä ei vielä ole, valittuna oman hyllynne ja omien arvioidenne '
        + 'perusteella. '
        + 'Jokainen ehdotus kertoo, miksi se on mukana — ja yhdellä napautuksella '
        + 'se siirtyy '
        + 'Toivelistalle.',
    },
    ko: {
      title: '이런 게임도 좋아할 거예요',
      body: '모임의 선반 아래쪽에 ‘이런 게임도 좋아할 거예요’ 링크가 생겼습니다. 아직 가지고 있지 않은 게임을, 여러분의 선반과 여러분이 매긴 평가를 바탕으로 골라 '
        + '줍니다. 제안마다 왜 골랐는지 이유가 함께 표시되고, 한 번 탭하면 위시리스트에 담깁니다.',
    },
  },
  /*
   * Deliberately GENERAL about what is on the page. Each figure appears only
   * once it clears its own minimum, so which of them a reader actually sees
   * depends on how big the instance is that day — naming them ("see the most
   * played game of the year!") would promise cards that may not be there.
   */
  {
    revision: '2026-08-13',
    kind: 'new',
    de: {
      title: 'Entdecken',
      body: 'Unter „Entdecken" steht jetzt, was auf Spielwirbel insgesamt los ist: '
        + 'wie viel hier zusammengekommen ist und welche Spiele gerade besonders '
        + 'oft im Regal stehen, gespielt oder gut bewertet werden. Du findest die '
        + 'Seite in diesem Menü.',
    },
    en: {
      title: 'Discover',
      body: 'A new "Discover" page shows what is going on across Spielwirbel as a '
        + 'whole: how much has come together here, and which games are currently '
        + 'on especially many shelves, played especially often, or rated '
        + 'especially well. You will find it in this menu.',
    },
    es: {
      title: 'Descubrir',
      body: 'En «Descubrir» ahora se ve qué ocurre en Spielwirbel en su conjunto: cuánto se ha '
        + 'reunido aquí y qué juegos están ahora mismo en especialmente muchas '
        + 'estanterías, se '
        + 'juegan especialmente a menudo o reciben especialmente buenas '
        + 'valoraciones. Encontrarás '
        + 'la página en este menú.',
    },
    fr: {
      title: 'Découvrir',
      body: 'Sous « Découvrir », on voit maintenant ce qui se passe sur Spielwirbel dans son '
        + 'ensemble : tout ce qui s’est rassemblé ici, et quels jeux sont en ce '
        + 'moment dans '
        + 'particulièrement beaucoup d’étagères, particulièrement souvent joués ou '
        + 'particulièrement bien notés. Vous trouverez la page dans ce menu.',
    },
    it: {
      title: 'Esplora',
      body: 'In «Esplora» si vede ora cosa succede su Spielwirbel nel suo insieme: quanto si è '
        + 'raccolto qui e quali giochi stanno in questo momento in particolarmente tanti '
        + 'scaffali, vengono giocati particolarmente spesso o valutati '
        + 'particolarmente bene. '
        + 'Trovi la pagina in questo menu.',
    },
    nl: {
      title: 'Ontdekken',
      body: 'Onder „Ontdekken" staat nu wat er op Spielwirbel als geheel gebeurt: hoeveel er hier '
        + 'is samengekomen en welke spellen op dit moment in bijzonder veel kasten '
        + 'staan, '
        + 'bijzonder vaak gespeeld of bijzonder goed beoordeeld worden. Je vindt de'
        + ' pagina in dit '
        + 'menu.',
    },
    pt: {
      title: 'Descobrir',
      body: 'Em «Descobrir» agora dá para ver o que acontece no Spielwirbel como um todo: quanto já '
        + 'se juntou por aqui e quais jogos estão neste momento em especialmente '
        + 'muitas estantes, '
        + 'são jogados com especial frequência ou recebem avaliações especialmente '
        + 'boas. Você '
        + 'encontra a página neste menu.',
    },
    fi: {
      title: 'Löydä',
      body: 'Kohdassa ”Löydä” näkyy nyt, mitä Spielwirbelissä kaiken kaikkiaan tapahtuu: kuinka '
        + 'paljon tänne on kertynyt ja mitkä pelit ovat juuri nyt erityisen monessa'
        + ' hyllyssä, '
        + 'erityisen usein pelattuja tai erityisen hyvin arvioituja. Löydät sivun tästä '
        + 'valikosta.',
    },
    ko: {
      title: '둘러보기',
      body: '‘둘러보기’에서 이제 Spielwirbel 전체의 흐름을 볼 수 있습니다. 여기에 얼마나 많은 것이 모였는지, 그리고 요즘 어떤 게임이 특히 많은 선반에 '
        + '놓여 있고, 특히 자주 플레이되며, 특히 좋은 평가를 받는지 보여 줍니다. 이 메뉴에서 페이지를 찾을 수 있습니다.',
    },
  },
  // { revision: '2026-08-20', kind: 'new', // or 'improved' / 'fixed'
  //   de: { title: 'Kurzer Titel', body: 'Was man jetzt tun kann.' },
  //   en: { title: 'Short title', body: 'What you can do now.' },
  //   es: { … }, fr: { … }, it: { … }, nl: { … }, pt: { … }, fi: { … }, ko: { … } },
  // — every code in public/js/locales.js, or the suite goes red naming the
  //   entry and the locale it is missing.
];

// The newest entry's revision, or null while the list is empty. Null is what
// makes "no dot, ever" the empty-list behaviour without a second flag.
function newsRevision() { return NEWS.length ? NEWS[0].revision : null; }

// The reader's own language, falling back to English and then German rather
// than straight to German like TERMS_CHANGELOG does. That document is legal
// text where the German version is authoritative; this is product copy, so
// English is the more useful fallback.
//
// Since #1087 that chain is DEFENSIVE, not the normal path: every entry carries
// every shipped locale, enforced by test/news-locales.test.js. It survives for
// an unknown code reaching this function at all — a stale `localStorage` value,
// a locale being removed from locales.js — where returning `undefined` would
// throw in the caller rather than render something.
function newsText(entry, lang) {
  return entry[lang] || entry.en || entry.de;
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = { NEWS, newsRevision, newsText };
}
