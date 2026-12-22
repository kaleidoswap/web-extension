export type ExternalLightningLocale = "de" | "es" | "fr" | "it" | "ja" | "ko" | "pt" | "zh";

const de = {
  "Create a BOLT11 invoice with your connected Lightning wallet.":
    "Erstelle eine BOLT11-Rechnung mit deiner verbundenen Lightning-Wallet.",
  "External Lightning balance": "Externes Lightning-Guthaben",
  "NWC connection URI": "NWC-Verbindungs-URI",
  "Paste the NIP-47 URI issued by your Lightning wallet. It is encrypted before being saved and is never shown again.":
    "Füge die von deiner Lightning-Wallet ausgegebene NIP-47-URI ein. Sie wird vor dem Speichern verschlüsselt und nie wieder angezeigt.",
  "Check the NWC connection URI, relay, wallet availability, and Bitcoin network.":
    "Prüfe NWC-Verbindungs-URI, Relay, Wallet-Verfügbarkeit und Bitcoin-Netzwerk.",
  "Forgetting removes this encrypted NWC connection. Switching nodes does not.":
    "Beim Vergessen wird diese verschlüsselte NWC-Verbindung entfernt. Beim Wechseln des Nodes nicht.",
  "Forget Lightning wallet": "Lightning-Wallet vergessen",
  "Forget this Lightning wallet? This permanently removes the saved NWC connection URI.":
    "Diese Lightning-Wallet vergessen? Dadurch wird die gespeicherte NWC-Verbindungs-URI dauerhaft entfernt.",
  "Lightning wallet forgotten": "Lightning-Wallet vergessen",
  "Choose one external Lightning node for deposits, withdrawals, and balance":
    "Wähle einen externen Lightning-Node für Einzahlungen, Auszahlungen und Guthaben",
  "Choose one external node. Only the selected node can receive, pay, or contribute to your portfolio. Switching keeps the other node's saved credentials.":
    "Wähle einen externen Node. Nur der ausgewählte Node kann empfangen, bezahlen oder zum Portfolio beitragen. Beim Wechseln bleiben die Zugangsdaten des anderen Nodes gespeichert.",
  "Lightning node selection required.": "Lightning-Node muss ausgewählt werden.",
  "Both node types were found after an upgrade. Neither is active or counted until you choose one below.":
    "Nach einem Upgrade wurden beide Node-Typen gefunden. Keiner ist aktiv oder wird gezählt, bis du unten einen auswählst.",
  "The selected node no longer has saved settings. Choose or configure a node below.":
    "Für den ausgewählten Node sind keine Einstellungen mehr gespeichert. Wähle oder konfiguriere unten einen Node.",
  "RGB Lightning node": "RGB-Lightning-Node",
  "Selecting the RGB Lightning node disconnects the node-less RGB connection while it is active.":
    "Die Auswahl des RGB-Lightning-Nodes trennt die node-lose RGB-Verbindung, solange er aktiv ist.",
  "Lightning wallet": "Lightning-Wallet",
  "Settings saved": "Einstellungen gespeichert",
  "NWC connection saved": "NWC-Verbindung gespeichert",
  Selected: "Ausgewählt",
  "Use this node": "Diesen Node verwenden",
  "Configure RGB Lightning node": "RGB-Lightning-Node konfigurieren",
  "Choose one node": "Einen Node auswählen",
  "No node selected": "Kein Node ausgewählt",
  "RGB Lightning node · connected": "RGB-Lightning-Node · verbunden",
  "RGB Lightning node · offline": "RGB-Lightning-Node · offline",
  "Lightning wallet · connected": "Lightning-Wallet · verbunden",
  "Lightning wallet · offline": "Lightning-Wallet · offline",
  "Switch to the RGB Lightning node? Your saved external Lightning wallet settings will be kept, but only the RGB Lightning node will be active.":
    "Switch to the RGB Lightning node? Your saved external Lightning wallet settings will be kept, but only the RGB Lightning node will be active.",
  "Switch to the RGB Lightning node? Your saved NWC connection will be kept, but only the RGB Lightning node will be active.":
    "Zum RGB-Lightning-Node wechseln? Deine gespeicherte NWC-Verbindung bleibt erhalten, aber nur der RGB-Lightning-Node ist aktiv.",
  "Switch to the Lightning wallet? Your saved RGB Lightning node settings will be kept, but only the Lightning wallet will be active.":
    "Zur Lightning-Wallet wechseln? Die gespeicherten Einstellungen des RGB-Lightning-Nodes bleiben erhalten, aber nur die Lightning-Wallet ist aktiv.",
  "Switch to the direct LND node? Your other saved Lightning credentials will be kept, but only the direct LND node will be active.":
    "Switch to the direct LND node? Your other saved Lightning credentials will be kept, but only the direct LND node will be active.",
  "Forget this direct LND node? This permanently removes the saved macaroon.":
    "Forget this direct LND node? This permanently removes the saved macaroon.",
  "Lightning node switched": "Lightning-Node gewechselt",
  "Switch failed": "Wechsel fehlgeschlagen",
  "The previous Lightning node remains selected. Check that the target node is online.":
    "Der vorherige Lightning-Node bleibt ausgewählt. Prüfe, ob der Ziel-Node online ist.",
  "BTC on Lightning": "BTC auf Lightning",
  "External channel balance": "Externes Kanalguthaben",
  "Lightning status is temporarily unavailable. Open it to retry or reconnect.":
    "Der Lightning-Status ist vorübergehend nicht verfügbar. Öffne ihn, um es erneut zu versuchen oder neu zu verbinden.",
  "Two saved external nodes need a choice. Neither balance is active or counted.":
    "Für zwei gespeicherte externe Nodes ist eine Auswahl nötig. Keines der Guthaben ist aktiv oder wird gezählt.",
  "The selected Lightning node is configured but currently offline.":
    "Der ausgewählte Lightning-Node ist konfiguriert, aber derzeit offline.",
  "Choose an RGB Lightning node or a Lightning wallet connection.":
    "Wähle einen RGB-Lightning-Node oder eine Lightning-Wallet-Verbindung.",
  "The selected external Bitcoin Lightning channel balance.":
    "Das ausgewählte externe Bitcoin-Lightning-Kanalguthaben.",
  "Lightning receive": "Lightning empfangen",
  "Lightning payments": "Lightning-Zahlungen",
  "External wallet": "Externe Wallet",
  "Nostr Wallet Connect": "Nostr Wallet Connect",
  "Choose in Settings": "In Einstellungen auswählen",
} as const;

type ExternalLightningKey = keyof typeof de;
type TranslationSet = Record<ExternalLightningKey, string>;

const es: TranslationSet = {
  "Create a BOLT11 invoice with your connected Lightning wallet.":
    "Crea una factura BOLT11 con tu cartera Lightning conectada.",
  "External Lightning balance": "Saldo Lightning externo",
  "NWC connection URI": "URI de conexión NWC",
  "Paste the NIP-47 URI issued by your Lightning wallet. It is encrypted before being saved and is never shown again.":
    "Pega la URI NIP-47 emitida por tu cartera Lightning. Se cifra antes de guardarse y no vuelve a mostrarse.",
  "Check the NWC connection URI, relay, wallet availability, and Bitcoin network.":
    "Comprueba la URI de conexión NWC, el relay, la disponibilidad de la cartera y la red de Bitcoin.",
  "Forgetting removes this encrypted NWC connection. Switching nodes does not.":
    "Olvidar elimina esta conexión NWC cifrada; cambiar de nodo no.",
  "Forget Lightning wallet": "Olvidar cartera Lightning",
  "Forget this Lightning wallet? This permanently removes the saved NWC connection URI.":
    "¿Olvidar esta cartera Lightning? Esto elimina permanentemente la URI de conexión NWC guardada.",
  "Lightning wallet forgotten": "Cartera Lightning olvidada",
  "Choose one external Lightning node for deposits, withdrawals, and balance":
    "Elige un nodo Lightning externo para depósitos, retiros y saldo",
  "Choose one external node. Only the selected node can receive, pay, or contribute to your portfolio. Switching keeps the other node's saved credentials.":
    "Elige un nodo externo. Solo el nodo seleccionado puede recibir, pagar o contribuir a tu cartera. Al cambiar, se conservan las credenciales del otro nodo.",
  "Lightning node selection required.": "Debes seleccionar un nodo Lightning.",
  "Both node types were found after an upgrade. Neither is active or counted until you choose one below.":
    "Se encontraron ambos tipos de nodo tras una actualización. Ninguno está activo ni se contabiliza hasta que elijas uno.",
  "The selected node no longer has saved settings. Choose or configure a node below.":
    "El nodo seleccionado ya no tiene ajustes guardados. Elige o configura un nodo.",
  "RGB Lightning node": "Nodo Lightning RGB",
  "Selecting the RGB Lightning node disconnects the node-less RGB connection while it is active.":
    "Al seleccionar el nodo Lightning RGB, se desconecta la conexión RGB sin nodo mientras esté activo.",
  "Lightning wallet": "Cartera Lightning",
  "Settings saved": "Ajustes guardados",
  "NWC connection saved": "Conexión NWC guardada",
  Selected: "Seleccionado",
  "Use this node": "Usar este nodo",
  "Configure RGB Lightning node": "Configurar nodo Lightning RGB",
  "Choose one node": "Elige un nodo",
  "No node selected": "Ningún nodo seleccionado",
  "RGB Lightning node · connected": "Nodo Lightning RGB · conectado",
  "RGB Lightning node · offline": "Nodo Lightning RGB · sin conexión",
  "Lightning wallet · connected": "Cartera Lightning · conectada",
  "Lightning wallet · offline": "Cartera Lightning · sin conexión",
  "Switch to the RGB Lightning node? Your saved external Lightning wallet settings will be kept, but only the RGB Lightning node will be active.":
    "Switch to the RGB Lightning node? Your saved external Lightning wallet settings will be kept, but only the RGB Lightning node will be active.",
  "Switch to the RGB Lightning node? Your saved NWC connection will be kept, but only the RGB Lightning node will be active.":
    "¿Cambiar al nodo Lightning RGB? Se conservará la conexión NWC, pero solo estará activo el nodo Lightning RGB.",
  "Switch to the Lightning wallet? Your saved RGB Lightning node settings will be kept, but only the Lightning wallet will be active.":
    "¿Cambiar a la cartera Lightning? Se conservarán los ajustes del nodo Lightning RGB, pero solo estará activa la cartera Lightning.",
  "Switch to the direct LND node? Your other saved Lightning credentials will be kept, but only the direct LND node will be active.":
    "Switch to the direct LND node? Your other saved Lightning credentials will be kept, but only the direct LND node will be active.",
  "Forget this direct LND node? This permanently removes the saved macaroon.":
    "Forget this direct LND node? This permanently removes the saved macaroon.",
  "Lightning node switched": "Nodo Lightning cambiado",
  "Switch failed": "Error al cambiar",
  "The previous Lightning node remains selected. Check that the target node is online.":
    "El nodo Lightning anterior sigue seleccionado. Comprueba que el nodo de destino esté en línea.",
  "BTC on Lightning": "BTC en Lightning",
  "External channel balance": "Saldo de canal externo",
  "Lightning status is temporarily unavailable. Open it to retry or reconnect.":
    "El estado de Lightning no está disponible temporalmente. Ábrelo para reintentar o reconectar.",
  "Two saved external nodes need a choice. Neither balance is active or counted.":
    "Debes elegir entre dos nodos externos guardados. Ningún saldo está activo ni se contabiliza.",
  "The selected Lightning node is configured but currently offline.":
    "El nodo Lightning seleccionado está configurado, pero sin conexión.",
  "Choose an RGB Lightning node or a Lightning wallet connection.":
    "Elige un nodo Lightning RGB o una conexión de cartera Lightning.",
  "The selected external Bitcoin Lightning channel balance.":
    "El saldo de canal Bitcoin Lightning externo seleccionado.",
  "Lightning receive": "Recibir por Lightning",
  "Lightning payments": "Pagos Lightning",
  "External wallet": "Cartera externa",
  "Nostr Wallet Connect": "Nostr Wallet Connect",
  "Choose in Settings": "Elegir en Ajustes",
};

const fr: TranslationSet = {
  "Create a BOLT11 invoice with your connected Lightning wallet.":
    "Créez une facture BOLT11 avec votre portefeuille Lightning connecté.",
  "External Lightning balance": "Solde Lightning externe",
  "NWC connection URI": "URI de connexion NWC",
  "Paste the NIP-47 URI issued by your Lightning wallet. It is encrypted before being saved and is never shown again.":
    "Collez l’URI NIP-47 fournie par votre portefeuille Lightning. Elle est chiffrée avant l’enregistrement et ne sera plus affichée.",
  "Check the NWC connection URI, relay, wallet availability, and Bitcoin network.":
    "Vérifiez l’URI de connexion NWC, le relais, la disponibilité du portefeuille et le réseau Bitcoin.",
  "Forgetting removes this encrypted NWC connection. Switching nodes does not.":
    "L’oubli supprime cette connexion NWC chiffrée, contrairement au changement de nœud.",
  "Forget Lightning wallet": "Oublier le portefeuille Lightning",
  "Forget this Lightning wallet? This permanently removes the saved NWC connection URI.":
    "Oublier ce portefeuille Lightning ? L’URI de connexion NWC enregistrée sera définitivement supprimée.",
  "Lightning wallet forgotten": "Portefeuille Lightning oublié",
  "Choose one external Lightning node for deposits, withdrawals, and balance":
    "Choisissez un nœud Lightning externe pour les dépôts, retraits et le solde",
  "Choose one external node. Only the selected node can receive, pay, or contribute to your portfolio. Switching keeps the other node's saved credentials.":
    "Choisissez un nœud externe. Seul le nœud sélectionné peut recevoir, payer ou contribuer au portefeuille. Le changement conserve les identifiants de l’autre nœud.",
  "Lightning node selection required.": "Sélection d’un nœud Lightning requise.",
  "Both node types were found after an upgrade. Neither is active or counted until you choose one below.":
    "Les deux types de nœud ont été trouvés après une mise à niveau. Aucun n’est actif ni comptabilisé avant votre choix.",
  "The selected node no longer has saved settings. Choose or configure a node below.":
    "Le nœud sélectionné n’a plus de réglages enregistrés. Choisissez ou configurez un nœud.",
  "RGB Lightning node": "Nœud Lightning RGB",
  "Selecting the RGB Lightning node disconnects the node-less RGB connection while it is active.":
    "La sélection du nœud Lightning RGB déconnecte la connexion RGB sans nœud tant qu’il est actif.",
  "Lightning wallet": "Portefeuille Lightning",
  "Settings saved": "Réglages enregistrés",
  "NWC connection saved": "Connexion NWC enregistrée",
  Selected: "Sélectionné",
  "Use this node": "Utiliser ce nœud",
  "Configure RGB Lightning node": "Configurer le nœud Lightning RGB",
  "Choose one node": "Choisir un nœud",
  "No node selected": "Aucun nœud sélectionné",
  "RGB Lightning node · connected": "Nœud Lightning RGB · connecté",
  "RGB Lightning node · offline": "Nœud Lightning RGB · hors ligne",
  "Lightning wallet · connected": "Portefeuille Lightning · connecté",
  "Lightning wallet · offline": "Portefeuille Lightning · hors ligne",
  "Switch to the RGB Lightning node? Your saved external Lightning wallet settings will be kept, but only the RGB Lightning node will be active.":
    "Switch to the RGB Lightning node? Your saved external Lightning wallet settings will be kept, but only the RGB Lightning node will be active.",
  "Switch to the RGB Lightning node? Your saved NWC connection will be kept, but only the RGB Lightning node will be active.":
    "Passer au nœud Lightning RGB ? La connexion NWC sera conservée, mais seul le nœud Lightning RGB sera actif.",
  "Switch to the Lightning wallet? Your saved RGB Lightning node settings will be kept, but only the Lightning wallet will be active.":
    "Passer au portefeuille Lightning ? Les réglages du nœud Lightning RGB seront conservés, mais seul le portefeuille Lightning sera actif.",
  "Switch to the direct LND node? Your other saved Lightning credentials will be kept, but only the direct LND node will be active.":
    "Switch to the direct LND node? Your other saved Lightning credentials will be kept, but only the direct LND node will be active.",
  "Forget this direct LND node? This permanently removes the saved macaroon.":
    "Forget this direct LND node? This permanently removes the saved macaroon.",
  "Lightning node switched": "Nœud Lightning changé",
  "Switch failed": "Échec du changement",
  "The previous Lightning node remains selected. Check that the target node is online.":
    "Le nœud Lightning précédent reste sélectionné. Vérifiez que le nœud cible est en ligne.",
  "BTC on Lightning": "BTC sur Lightning",
  "External channel balance": "Solde de canal externe",
  "Lightning status is temporarily unavailable. Open it to retry or reconnect.":
    "L’état Lightning est temporairement indisponible. Ouvrez-le pour réessayer ou vous reconnecter.",
  "Two saved external nodes need a choice. Neither balance is active or counted.":
    "Deux nœuds externes enregistrés nécessitent un choix. Aucun solde n’est actif ni comptabilisé.",
  "The selected Lightning node is configured but currently offline.":
    "Le nœud Lightning sélectionné est configuré mais actuellement hors ligne.",
  "Choose an RGB Lightning node or a Lightning wallet connection.":
    "Choisissez un nœud Lightning RGB ou une connexion de portefeuille Lightning.",
  "The selected external Bitcoin Lightning channel balance.":
    "Le solde du canal Bitcoin Lightning externe sélectionné.",
  "Lightning receive": "Réception Lightning",
  "Lightning payments": "Paiements Lightning",
  "External wallet": "Portefeuille externe",
  "Nostr Wallet Connect": "Nostr Wallet Connect",
  "Choose in Settings": "Choisir dans Réglages",
};

const it: TranslationSet = {
  "Create a BOLT11 invoice with your connected Lightning wallet.":
    "Crea una fattura BOLT11 con il wallet Lightning connesso.",
  "External Lightning balance": "Saldo Lightning esterno",
  "NWC connection URI": "URI di connessione NWC",
  "Paste the NIP-47 URI issued by your Lightning wallet. It is encrypted before being saved and is never shown again.":
    "Incolla l’URI NIP-47 fornito dal wallet Lightning. Viene cifrato prima del salvataggio e non sarà più mostrato.",
  "Check the NWC connection URI, relay, wallet availability, and Bitcoin network.":
    "Controlla l’URI di connessione NWC, il relay, la disponibilità del wallet e la rete Bitcoin.",
  "Forgetting removes this encrypted NWC connection. Switching nodes does not.":
    "Dimenticare rimuove questa connessione NWC cifrata; cambiare nodo no.",
  "Forget Lightning wallet": "Dimentica wallet Lightning",
  "Forget this Lightning wallet? This permanently removes the saved NWC connection URI.":
    "Dimenticare questo wallet Lightning? L’URI di connessione NWC salvato verrà rimosso definitivamente.",
  "Lightning wallet forgotten": "Wallet Lightning dimenticato",
  "Choose one external Lightning node for deposits, withdrawals, and balance":
    "Scegli un nodo Lightning esterno per depositi, prelievi e saldo",
  "Choose one external node. Only the selected node can receive, pay, or contribute to your portfolio. Switching keeps the other node's saved credentials.":
    "Scegli un nodo esterno. Solo il nodo selezionato può ricevere, pagare o contribuire al portafoglio. Il cambio conserva le credenziali dell’altro nodo.",
  "Lightning node selection required.": "È necessario selezionare un nodo Lightning.",
  "Both node types were found after an upgrade. Neither is active or counted until you choose one below.":
    "Dopo un aggiornamento sono stati trovati entrambi i tipi di nodo. Nessuno è attivo o conteggiato finché non ne scegli uno.",
  "The selected node no longer has saved settings. Choose or configure a node below.":
    "Il nodo selezionato non ha più impostazioni salvate. Scegli o configura un nodo.",
  "RGB Lightning node": "Nodo Lightning RGB",
  "Selecting the RGB Lightning node disconnects the node-less RGB connection while it is active.":
    "Selezionando il nodo Lightning RGB, la connessione RGB senza nodo viene disconnessa finché il nodo è attivo.",
  "Lightning wallet": "Wallet Lightning",
  "Settings saved": "Impostazioni salvate",
  "NWC connection saved": "Connessione NWC salvata",
  Selected: "Selezionato",
  "Use this node": "Usa questo nodo",
  "Configure RGB Lightning node": "Configura nodo Lightning RGB",
  "Choose one node": "Scegli un nodo",
  "No node selected": "Nessun nodo selezionato",
  "RGB Lightning node · connected": "Nodo Lightning RGB · connesso",
  "RGB Lightning node · offline": "Nodo Lightning RGB · offline",
  "Lightning wallet · connected": "Wallet Lightning · connesso",
  "Lightning wallet · offline": "Wallet Lightning · offline",
  "Switch to the RGB Lightning node? Your saved external Lightning wallet settings will be kept, but only the RGB Lightning node will be active.":
    "Switch to the RGB Lightning node? Your saved external Lightning wallet settings will be kept, but only the RGB Lightning node will be active.",
  "Switch to the RGB Lightning node? Your saved NWC connection will be kept, but only the RGB Lightning node will be active.":
    "Passare al nodo Lightning RGB? La connessione NWC verrà conservata, ma sarà attivo solo il nodo Lightning RGB.",
  "Switch to the Lightning wallet? Your saved RGB Lightning node settings will be kept, but only the Lightning wallet will be active.":
    "Passare al wallet Lightning? Le impostazioni del nodo Lightning RGB verranno conservate, ma sarà attivo solo il wallet Lightning.",
  "Switch to the direct LND node? Your other saved Lightning credentials will be kept, but only the direct LND node will be active.":
    "Switch to the direct LND node? Your other saved Lightning credentials will be kept, but only the direct LND node will be active.",
  "Forget this direct LND node? This permanently removes the saved macaroon.":
    "Forget this direct LND node? This permanently removes the saved macaroon.",
  "Lightning node switched": "Nodo Lightning cambiato",
  "Switch failed": "Cambio non riuscito",
  "The previous Lightning node remains selected. Check that the target node is online.":
    "Il nodo Lightning precedente resta selezionato. Verifica che il nodo di destinazione sia online.",
  "BTC on Lightning": "BTC su Lightning",
  "External channel balance": "Saldo canale esterno",
  "Lightning status is temporarily unavailable. Open it to retry or reconnect.":
    "Lo stato Lightning è temporaneamente non disponibile. Aprilo per riprovare o riconnetterti.",
  "Two saved external nodes need a choice. Neither balance is active or counted.":
    "Due nodi esterni salvati richiedono una scelta. Nessun saldo è attivo o conteggiato.",
  "The selected Lightning node is configured but currently offline.":
    "Il nodo Lightning selezionato è configurato ma al momento offline.",
  "Choose an RGB Lightning node or a Lightning wallet connection.":
    "Scegli un nodo Lightning RGB o una connessione wallet Lightning.",
  "The selected external Bitcoin Lightning channel balance.":
    "Il saldo del canale Bitcoin Lightning esterno selezionato.",
  "Lightning receive": "Ricezione Lightning",
  "Lightning payments": "Pagamenti Lightning",
  "External wallet": "Wallet esterno",
  "Nostr Wallet Connect": "Nostr Wallet Connect",
  "Choose in Settings": "Scegli nelle Impostazioni",
};

const pt: TranslationSet = {
  "Create a BOLT11 invoice with your connected Lightning wallet.":
    "Crie uma fatura BOLT11 com sua carteira Lightning conectada.",
  "External Lightning balance": "Saldo Lightning externo",
  "NWC connection URI": "URI de conexão NWC",
  "Paste the NIP-47 URI issued by your Lightning wallet. It is encrypted before being saved and is never shown again.":
    "Cole o URI NIP-47 emitido pela sua carteira Lightning. Ele é criptografado antes de ser salvo e não será exibido novamente.",
  "Check the NWC connection URI, relay, wallet availability, and Bitcoin network.":
    "Verifique o URI de conexão NWC, o relay, a disponibilidade da carteira e a rede Bitcoin.",
  "Forgetting removes this encrypted NWC connection. Switching nodes does not.":
    "Esquecer remove esta conexão NWC criptografada; trocar de nó não.",
  "Forget Lightning wallet": "Esquecer carteira Lightning",
  "Forget this Lightning wallet? This permanently removes the saved NWC connection URI.":
    "Esquecer esta carteira Lightning? Isso remove permanentemente o URI de conexão NWC salvo.",
  "Lightning wallet forgotten": "Carteira Lightning esquecida",
  "Choose one external Lightning node for deposits, withdrawals, and balance":
    "Escolha um nó Lightning externo para depósitos, saques e saldo",
  "Choose one external node. Only the selected node can receive, pay, or contribute to your portfolio. Switching keeps the other node's saved credentials.":
    "Escolha um nó externo. Só o nó selecionado pode receber, pagar ou contribuir para o portfólio. A troca mantém as credenciais do outro nó.",
  "Lightning node selection required.": "É necessário selecionar um nó Lightning.",
  "Both node types were found after an upgrade. Neither is active or counted until you choose one below.":
    "Os dois tipos de nó foram encontrados após uma atualização. Nenhum fica ativo ou é contabilizado até você escolher um.",
  "The selected node no longer has saved settings. Choose or configure a node below.":
    "O nó selecionado não tem mais configurações salvas. Escolha ou configure um nó.",
  "RGB Lightning node": "Nó Lightning RGB",
  "Selecting the RGB Lightning node disconnects the node-less RGB connection while it is active.":
    "Selecionar o nó Lightning RGB desconecta a conexão RGB sem nó enquanto ele estiver ativo.",
  "Lightning wallet": "Carteira Lightning",
  "Settings saved": "Configurações salvas",
  "NWC connection saved": "Conexão NWC salva",
  Selected: "Selecionado",
  "Use this node": "Usar este nó",
  "Configure RGB Lightning node": "Configurar nó Lightning RGB",
  "Choose one node": "Escolha um nó",
  "No node selected": "Nenhum nó selecionado",
  "RGB Lightning node · connected": "Nó Lightning RGB · conectado",
  "RGB Lightning node · offline": "Nó Lightning RGB · offline",
  "Lightning wallet · connected": "Carteira Lightning · conectada",
  "Lightning wallet · offline": "Carteira Lightning · offline",
  "Switch to the RGB Lightning node? Your saved external Lightning wallet settings will be kept, but only the RGB Lightning node will be active.":
    "Switch to the RGB Lightning node? Your saved external Lightning wallet settings will be kept, but only the RGB Lightning node will be active.",
  "Switch to the RGB Lightning node? Your saved NWC connection will be kept, but only the RGB Lightning node will be active.":
    "Trocar para o nó Lightning RGB? A conexão NWC será mantida, mas só o nó Lightning RGB ficará ativo.",
  "Switch to the Lightning wallet? Your saved RGB Lightning node settings will be kept, but only the Lightning wallet will be active.":
    "Trocar para a carteira Lightning? As configurações do nó Lightning RGB serão mantidas, mas só a carteira Lightning ficará ativa.",
  "Switch to the direct LND node? Your other saved Lightning credentials will be kept, but only the direct LND node will be active.":
    "Switch to the direct LND node? Your other saved Lightning credentials will be kept, but only the direct LND node will be active.",
  "Forget this direct LND node? This permanently removes the saved macaroon.":
    "Forget this direct LND node? This permanently removes the saved macaroon.",
  "Lightning node switched": "Nó Lightning trocado",
  "Switch failed": "Falha ao trocar",
  "The previous Lightning node remains selected. Check that the target node is online.":
    "O nó Lightning anterior continua selecionado. Verifique se o nó de destino está online.",
  "BTC on Lightning": "BTC na Lightning",
  "External channel balance": "Saldo de canal externo",
  "Lightning status is temporarily unavailable. Open it to retry or reconnect.":
    "O status da Lightning está temporariamente indisponível. Abra para tentar novamente ou reconectar.",
  "Two saved external nodes need a choice. Neither balance is active or counted.":
    "Dois nós externos salvos exigem uma escolha. Nenhum saldo está ativo ou é contabilizado.",
  "The selected Lightning node is configured but currently offline.":
    "O nó Lightning selecionado está configurado, mas offline.",
  "Choose an RGB Lightning node or a Lightning wallet connection.":
    "Escolha um nó Lightning RGB ou uma conexão de carteira Lightning.",
  "The selected external Bitcoin Lightning channel balance.":
    "O saldo do canal Bitcoin Lightning externo selecionado.",
  "Lightning receive": "Recebimento Lightning",
  "Lightning payments": "Pagamentos Lightning",
  "External wallet": "Carteira externa",
  "Nostr Wallet Connect": "Nostr Wallet Connect",
  "Choose in Settings": "Escolher nas Configurações",
};

const ja: TranslationSet = {
  "Create a BOLT11 invoice with your connected Lightning wallet.":
    "接続済みのLightningウォレットでBOLT11インボイスを作成します。",
  "External Lightning balance": "外部Lightning残高",
  "NWC connection URI": "NWC接続URI",
  "Paste the NIP-47 URI issued by your Lightning wallet. It is encrypted before being saved and is never shown again.":
    "Lightningウォレットが発行したNIP-47 URIを貼り付けてください。保存前に暗号化され、再表示されません。",
  "Check the NWC connection URI, relay, wallet availability, and Bitcoin network.":
    "NWC接続URI、リレー、ウォレットの稼働状況、Bitcoinネットワークを確認してください。",
  "Forgetting removes this encrypted NWC connection. Switching nodes does not.":
    "削除すると暗号化済みNWC接続が消去されます。ノードの切り替えでは消去されません。",
  "Forget Lightning wallet": "Lightningウォレットを削除",
  "Forget this Lightning wallet? This permanently removes the saved NWC connection URI.":
    "このLightningウォレットを削除しますか？保存済みのNWC接続URIは完全に削除されます。",
  "Lightning wallet forgotten": "Lightningウォレットを削除しました",
  "Choose one external Lightning node for deposits, withdrawals, and balance":
    "入金、出金、残高に使う外部Lightningノードを1つ選択",
  "Choose one external node. Only the selected node can receive, pay, or contribute to your portfolio. Switching keeps the other node's saved credentials.":
    "外部ノードを1つ選択してください。受取、支払い、ポートフォリオへの反映は選択中のノードだけです。切り替えても他方の認証情報は保存されます。",
  "Lightning node selection required.": "Lightningノードを選択してください。",
  "Both node types were found after an upgrade. Neither is active or counted until you choose one below.":
    "更新後に両方のノードが見つかりました。以下で1つ選択するまで、どちらも有効化・集計されません。",
  "The selected node no longer has saved settings. Choose or configure a node below.":
    "選択中のノードに保存済み設定がありません。以下でノードを選択または設定してください。",
  "RGB Lightning node": "RGB Lightningノード",
  "Selecting the RGB Lightning node disconnects the node-less RGB connection while it is active.":
    "RGB Lightningノードを選択すると、そのノードが有効な間はノードレスRGB接続が切断されます。",
  "Lightning wallet": "Lightningウォレット",
  "Settings saved": "設定保存済み",
  "NWC connection saved": "NWC接続保存済み",
  Selected: "選択中",
  "Use this node": "このノードを使用",
  "Configure RGB Lightning node": "RGB Lightningノードを設定",
  "Choose one node": "ノードを選択",
  "No node selected": "ノード未選択",
  "RGB Lightning node · connected": "RGB Lightningノード · 接続済み",
  "RGB Lightning node · offline": "RGB Lightningノード · オフライン",
  "Lightning wallet · connected": "Lightningウォレット · 接続済み",
  "Lightning wallet · offline": "Lightningウォレット · オフライン",
  "Switch to the RGB Lightning node? Your saved external Lightning wallet settings will be kept, but only the RGB Lightning node will be active.":
    "Switch to the RGB Lightning node? Your saved external Lightning wallet settings will be kept, but only the RGB Lightning node will be active.",
  "Switch to the RGB Lightning node? Your saved NWC connection will be kept, but only the RGB Lightning node will be active.":
    "RGB Lightningノードに切り替えますか？保存済みNWC接続は保持されますが、RGB Lightningノードだけが有効になります。",
  "Switch to the Lightning wallet? Your saved RGB Lightning node settings will be kept, but only the Lightning wallet will be active.":
    "Lightningウォレットに切り替えますか？保存済みRGB Lightningノード設定は保持されますが、Lightningウォレットだけが有効になります。",
  "Switch to the direct LND node? Your other saved Lightning credentials will be kept, but only the direct LND node will be active.":
    "Switch to the direct LND node? Your other saved Lightning credentials will be kept, but only the direct LND node will be active.",
  "Forget this direct LND node? This permanently removes the saved macaroon.":
    "Forget this direct LND node? This permanently removes the saved macaroon.",
  "Lightning node switched": "Lightningノードを切り替えました",
  "Switch failed": "切り替えに失敗しました",
  "The previous Lightning node remains selected. Check that the target node is online.":
    "以前のLightningノードが引き続き選択されています。切り替え先がオンラインか確認してください。",
  "BTC on Lightning": "Lightning上のBTC",
  "External channel balance": "外部チャネル残高",
  "Lightning status is temporarily unavailable. Open it to retry or reconnect.":
    "Lightning状態を一時的に取得できません。開いて再試行または再接続してください。",
  "Two saved external nodes need a choice. Neither balance is active or counted.":
    "保存済み外部ノードが2つあります。選択するまで、どちらの残高も有効化・集計されません。",
  "The selected Lightning node is configured but currently offline.":
    "選択中のLightningノードは設定済みですが、現在オフラインです。",
  "Choose an RGB Lightning node or a Lightning wallet connection.":
    "RGB LightningノードまたはLightningウォレット接続を選択してください。",
  "The selected external Bitcoin Lightning channel balance.":
    "選択中の外部Bitcoin Lightningチャネル残高です。",
  "Lightning receive": "Lightning受取",
  "Lightning payments": "Lightning支払い",
  "External wallet": "外部ウォレット",
  "Nostr Wallet Connect": "Nostr Wallet Connect",
  "Choose in Settings": "設定で選択",
};

const ko: TranslationSet = {
  "Create a BOLT11 invoice with your connected Lightning wallet.":
    "연결된 Lightning 지갑으로 BOLT11 인보이스를 만드세요.",
  "External Lightning balance": "외부 Lightning 잔액",
  "NWC connection URI": "NWC 연결 URI",
  "Paste the NIP-47 URI issued by your Lightning wallet. It is encrypted before being saved and is never shown again.":
    "Lightning 지갑에서 발급한 NIP-47 URI를 붙여넣으세요. 저장 전에 암호화되며 다시 표시되지 않습니다.",
  "Check the NWC connection URI, relay, wallet availability, and Bitcoin network.":
    "NWC 연결 URI, 릴레이, 지갑 상태 및 Bitcoin 네트워크를 확인하세요.",
  "Forgetting removes this encrypted NWC connection. Switching nodes does not.":
    "삭제하면 암호화된 NWC 연결이 제거됩니다. 노드 전환은 연결을 제거하지 않습니다.",
  "Forget Lightning wallet": "Lightning 지갑 삭제",
  "Forget this Lightning wallet? This permanently removes the saved NWC connection URI.":
    "이 Lightning 지갑을 삭제할까요? 저장된 NWC 연결 URI가 영구적으로 제거됩니다.",
  "Lightning wallet forgotten": "Lightning 지갑 삭제됨",
  "Choose one external Lightning node for deposits, withdrawals, and balance":
    "입금, 출금 및 잔액에 사용할 외부 Lightning 노드 하나 선택",
  "Choose one external node. Only the selected node can receive, pay, or contribute to your portfolio. Switching keeps the other node's saved credentials.":
    "외부 노드 하나를 선택하세요. 선택한 노드만 수신, 결제 및 포트폴리오 반영에 사용됩니다. 전환해도 다른 노드의 자격 증명은 보존됩니다.",
  "Lightning node selection required.": "Lightning 노드를 선택해야 합니다.",
  "Both node types were found after an upgrade. Neither is active or counted until you choose one below.":
    "업그레이드 후 두 노드 유형이 모두 발견되었습니다. 아래에서 하나를 선택할 때까지 어느 쪽도 활성화되거나 합산되지 않습니다.",
  "The selected node no longer has saved settings. Choose or configure a node below.":
    "선택한 노드에 저장된 설정이 없습니다. 아래에서 노드를 선택하거나 구성하세요.",
  "RGB Lightning node": "RGB Lightning 노드",
  "Selecting the RGB Lightning node disconnects the node-less RGB connection while it is active.":
    "RGB Lightning 노드를 선택하면 해당 노드가 활성화된 동안 노드 없는 RGB 연결이 해제됩니다.",
  "Lightning wallet": "Lightning 지갑",
  "Settings saved": "설정 저장됨",
  "NWC connection saved": "NWC 연결 저장됨",
  Selected: "선택됨",
  "Use this node": "이 노드 사용",
  "Configure RGB Lightning node": "RGB Lightning 노드 구성",
  "Choose one node": "노드 하나 선택",
  "No node selected": "선택된 노드 없음",
  "RGB Lightning node · connected": "RGB Lightning 노드 · 연결됨",
  "RGB Lightning node · offline": "RGB Lightning 노드 · 오프라인",
  "Lightning wallet · connected": "Lightning 지갑 · 연결됨",
  "Lightning wallet · offline": "Lightning 지갑 · 오프라인",
  "Switch to the RGB Lightning node? Your saved external Lightning wallet settings will be kept, but only the RGB Lightning node will be active.":
    "Switch to the RGB Lightning node? Your saved external Lightning wallet settings will be kept, but only the RGB Lightning node will be active.",
  "Switch to the RGB Lightning node? Your saved NWC connection will be kept, but only the RGB Lightning node will be active.":
    "RGB Lightning 노드로 전환할까요? 저장된 NWC 연결은 유지되지만 RGB Lightning 노드만 활성화됩니다.",
  "Switch to the Lightning wallet? Your saved RGB Lightning node settings will be kept, but only the Lightning wallet will be active.":
    "Lightning 지갑으로 전환할까요? 저장된 RGB Lightning 노드 설정은 유지되지만 Lightning 지갑만 활성화됩니다.",
  "Switch to the direct LND node? Your other saved Lightning credentials will be kept, but only the direct LND node will be active.":
    "Switch to the direct LND node? Your other saved Lightning credentials will be kept, but only the direct LND node will be active.",
  "Forget this direct LND node? This permanently removes the saved macaroon.":
    "Forget this direct LND node? This permanently removes the saved macaroon.",
  "Lightning node switched": "Lightning 노드 전환됨",
  "Switch failed": "전환 실패",
  "The previous Lightning node remains selected. Check that the target node is online.":
    "이전 Lightning 노드가 계속 선택되어 있습니다. 대상 노드가 온라인인지 확인하세요.",
  "BTC on Lightning": "Lightning의 BTC",
  "External channel balance": "외부 채널 잔액",
  "Lightning status is temporarily unavailable. Open it to retry or reconnect.":
    "Lightning 상태를 일시적으로 확인할 수 없습니다. 열어서 재시도하거나 다시 연결하세요.",
  "Two saved external nodes need a choice. Neither balance is active or counted.":
    "저장된 외부 노드 두 개 중 하나를 선택해야 합니다. 어느 잔액도 활성화되거나 합산되지 않습니다.",
  "The selected Lightning node is configured but currently offline.":
    "선택한 Lightning 노드는 구성되어 있지만 현재 오프라인입니다.",
  "Choose an RGB Lightning node or a Lightning wallet connection.":
    "RGB Lightning 노드 또는 Lightning 지갑 연결을 선택하세요.",
  "The selected external Bitcoin Lightning channel balance.":
    "선택한 외부 Bitcoin Lightning 채널 잔액입니다.",
  "Lightning receive": "Lightning 수신",
  "Lightning payments": "Lightning 결제",
  "External wallet": "외부 지갑",
  "Nostr Wallet Connect": "Nostr Wallet Connect",
  "Choose in Settings": "설정에서 선택",
};

const zh: TranslationSet = {
  "Create a BOLT11 invoice with your connected Lightning wallet.":
    "使用已连接的闪电钱包创建 BOLT11 发票。",
  "External Lightning balance": "外部闪电余额",
  "NWC connection URI": "NWC 连接 URI",
  "Paste the NIP-47 URI issued by your Lightning wallet. It is encrypted before being saved and is never shown again.":
    "粘贴闪电钱包签发的 NIP-47 URI。保存前会加密，之后不会再次显示。",
  "Check the NWC connection URI, relay, wallet availability, and Bitcoin network.":
    "请检查 NWC 连接 URI、中继、钱包可用性和 Bitcoin 网络。",
  "Forgetting removes this encrypted NWC connection. Switching nodes does not.":
    "忘记钱包会删除此加密 NWC 连接；切换节点不会。",
  "Forget Lightning wallet": "忘记闪电钱包",
  "Forget this Lightning wallet? This permanently removes the saved NWC connection URI.":
    "要忘记此闪电钱包吗？这会永久删除已保存的 NWC 连接 URI。",
  "Lightning wallet forgotten": "已忘记闪电钱包",
  "Choose one external Lightning node for deposits, withdrawals, and balance":
    "为充值、提现和余额选择一个外部闪电节点",
  "Choose one external node. Only the selected node can receive, pay, or contribute to your portfolio. Switching keeps the other node's saved credentials.":
    "请选择一个外部节点。只有所选节点可用于收款、付款或计入资产组合。切换时会保留另一节点的凭据。",
  "Lightning node selection required.": "需要选择闪电节点。",
  "Both node types were found after an upgrade. Neither is active or counted until you choose one below.":
    "升级后发现了两种节点。在下方选择一个之前，二者都不会启用或计入余额。",
  "The selected node no longer has saved settings. Choose or configure a node below.":
    "所选节点已没有保存的设置。请在下方选择或配置节点。",
  "RGB Lightning node": "RGB 闪电节点",
  "Selecting the RGB Lightning node disconnects the node-less RGB connection while it is active.":
    "选择 RGB Lightning 节点后，该节点启用期间将断开无节点 RGB 连接。",
  "Lightning wallet": "闪电钱包",
  "Settings saved": "设置已保存",
  "NWC connection saved": "NWC 连接已保存",
  Selected: "已选择",
  "Use this node": "使用此节点",
  "Configure RGB Lightning node": "配置 RGB 闪电节点",
  "Choose one node": "选择一个节点",
  "No node selected": "未选择节点",
  "RGB Lightning node · connected": "RGB 闪电节点 · 已连接",
  "RGB Lightning node · offline": "RGB 闪电节点 · 离线",
  "Lightning wallet · connected": "闪电钱包 · 已连接",
  "Lightning wallet · offline": "闪电钱包 · 离线",
  "Switch to the RGB Lightning node? Your saved external Lightning wallet settings will be kept, but only the RGB Lightning node will be active.":
    "Switch to the RGB Lightning node? Your saved external Lightning wallet settings will be kept, but only the RGB Lightning node will be active.",
  "Switch to the RGB Lightning node? Your saved NWC connection will be kept, but only the RGB Lightning node will be active.":
    "切换到 RGB 闪电节点吗？已保存的 NWC 连接会保留，但只有 RGB 闪电节点会启用。",
  "Switch to the Lightning wallet? Your saved RGB Lightning node settings will be kept, but only the Lightning wallet will be active.":
    "切换到闪电钱包吗？已保存的 RGB 闪电节点设置会保留，但只有闪电钱包会启用。",
  "Switch to the direct LND node? Your other saved Lightning credentials will be kept, but only the direct LND node will be active.":
    "Switch to the direct LND node? Your other saved Lightning credentials will be kept, but only the direct LND node will be active.",
  "Forget this direct LND node? This permanently removes the saved macaroon.":
    "Forget this direct LND node? This permanently removes the saved macaroon.",
  "Lightning node switched": "已切换闪电节点",
  "Switch failed": "切换失败",
  "The previous Lightning node remains selected. Check that the target node is online.":
    "先前的闪电节点仍处于选中状态。请检查目标节点是否在线。",
  "BTC on Lightning": "闪电网络上的 BTC",
  "External channel balance": "外部通道余额",
  "Lightning status is temporarily unavailable. Open it to retry or reconnect.":
    "暂时无法获取闪电状态。请打开后重试或重新连接。",
  "Two saved external nodes need a choice. Neither balance is active or counted.":
    "需要在两个已保存的外部节点之间选择。二者的余额都不会启用或计入。",
  "The selected Lightning node is configured but currently offline.":
    "所选闪电节点已配置，但当前离线。",
  "Choose an RGB Lightning node or a Lightning wallet connection.":
    "请选择 RGB 闪电节点或闪电钱包连接。",
  "The selected external Bitcoin Lightning channel balance.": "所选外部 Bitcoin 闪电通道余额。",
  "Lightning receive": "闪电收款",
  "Lightning payments": "闪电付款",
  "External wallet": "外部钱包",
  "Nostr Wallet Connect": "Nostr Wallet Connect",
  "Choose in Settings": "在设置中选择",
};

const TRANSLATIONS = { de, es, fr, it, pt, ja, ko, zh } satisfies Record<
  ExternalLightningLocale,
  TranslationSet
>;

export function getExternalLightningStatic(locale: ExternalLightningLocale): TranslationSet {
  return TRANSLATIONS[locale];
}
