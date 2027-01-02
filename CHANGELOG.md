# Journal de NestorCut

Une entrée par version mise en production. En langage d'atelier — jamais de
noms de lots internes. La version affichée dans l'en-tête est le
`MAJEUR.MINEUR` ; ici et dans le pied de page, le numéro complet.

## V0.9.51

*FR*

- Ouvrez plusieurs projets dans les onglets de NestorCut. Passez de l’un à l’autre sans interrompre les calculs ni perdre vos réglages, vos choix de calques DXF ou une retouche en cours.
- Dans un même profil de navigateur, un projet déjà ouvert reste réservé à sa fenêtre. Pour le reprendre ailleurs, fermez son onglet dans NestorCut, puis cliquez sur **Réessayer** dans l’autre fenêtre.
- Dans le comparateur, indiquez le coût du remplacement d’une tôle par une autre de même format. Pour trois tôles, le devis compte trois chargements et deux changements.
- Consultez la surface en chute et sa valeur avant récupération, à l’écran, à l’impression et dans le CSV. Cette valeur est déjà comprise dans le coût matière. À coût égal, le comparateur privilégie la plus petite chute quand les surfaces sont connues.
- Une polyligne ouverte et droite peut longer plusieurs pièces. Si les contours sont sans ambiguïté, l’éclatement et l’export DXF conservent chaque segment sans ajouter de coupe entre les pièces.
- Dans un bloc rigide avec des arcs, les contours peuvent rester plus proches que le jeu demandé entre les exemplaires. NestorCut vérifie toujours les recouvrements et les distances aux bords.

*EN*

- Open several projects in NestorCut tabs. Switch projects while calculations continue and keep your settings, DXF layer choices and unsaved layout edits.
- Within one browser profile, only one window can edit a project at a time. To move it to another window, close its NestorCut tab in the first window and retry in the second.
- Set a cost for replacing a sheet with another of the same size in the format comparison. Three sheets incur three loading charges and two changeovers.
- See unused sheet area and its value before recovery on screen, in print and in the CSV. This value is already included in material cost. When totals match and areas are known, the comparison favors the layout with less waste.
- A straight open polyline can span several parts. When the outlines are unambiguous, splitting parts and exporting DXF now preserve each segment without adding a cut between parts.
- Inside a rigid block with arcs, outlines can stay closer together than the gap set between copies. NestorCut still checks for overlaps and sheet edge clearance.

## V0.9.50

*FR*

- Comparez la même commande sur deux ou trois formats de tôles rectangulaires. Ajustez les prix sans relancer les calculs et voyez combien de tôles acheter.
- Pour chaque format, ouvrez l’option chiffrée et lisez l’écart au coût minimal au centime près.
- Le comparateur distingue le temps accordé à la recherche du temps écoulé, attente et préparation comprises. Il ne classe pas les formats si les temps accordés diffèrent.
- L’estimation du nombre de tôles indique l’emprise avec jeu et le remplissage supposé de 85 %. Si le remplissage des trous est activé, elle peut tenir compte des petites pièces qui entrent dans les ouvertures.
- Au démarrage, le bouton **Choisir des fichiers** reste désactivé jusqu’à ce que l’import soit prêt.
- Après l’import, le titre du projet et le volet des projets affichent le même nom. Le nom du fichier SheetCam `.job` est prioritaire.
- Après un nouveau calcul, chaque `.job` SheetCam reprend les dimensions de sa tôle rectangulaire si le fichier source utilise l’origine 6, avec `X1=0`, `Y1=0`, des axes positifs et `isPolygon=0`.
- À l’import d’un `.job`, NestorCut vous avertit si l’une des coordonnées d’un coin de la zone d’exclusion est différente de zéro. Le calcul ne réserve pas cette zone. Vérifiez-la dans SheetCam avant de couper.
- Sur une copie du plan, déplacez des pièces entre tôles et réoptimisez autour des pièces verrouillées.
- Le ZIP téléchargé depuis le rapport regroupe les DXF de l’option affichée, même pour une copie retouchée. Les limites de téléchargement restent les mêmes.
- À l’import DXF, vérifiez les calques de découpe, de marquage et d’information. Les marquages suivent les pièces à l’export. Les calques d’information sont exclus du DXF.
- À l’export DXF en millimètres, le positionnement des rectangles gagne en précision pour les décalages par pas de 0,001 mm et les rotations par quarts de tour.
- À jeu nul, NestorCut préserve mieux les pointes des pièces et les bords des trous. Le contrôle du DXF distingue mieux les simples contacts des recouvrements entre pièces polygonales.
- Sur tôle rectangulaire, les nouveaux rapports corrigent des estimations de chute trop grandes ou trop petites. Le signe ≈ indique que les dimensions sont approximatives.
- Le fichier `.nestorcut` conserve les dessins et les réglages, sans les verrous de placement. Téléchargez les résultats séparément avant de vous déconnecter.
- À l’ouverture d’un fichier `.nestorcut`, NestorCut vérifie que le navigateur a bien enregistré les tôles importées.
- NestorCut renforce le contrôle d’accès aux fichiers de chaque projet et signale les échecs d’enregistrement local. Seuls les plans confirmés peuvent servir de référence ou être retouchés sur une copie.
- Si la réponse du serveur se perd, NestorCut vérifie si le plan confirmé est disponible dans ce navigateur.
- Si le lancement s’interrompt avant la création du calcul, une unité du quota Free peut rester réservée pendant 10 minutes. Passé ce délai, rouvrez les résultats du projet ou lancez un nouveau calcul pour la récupérer.
- Les aperçus des résultats archivés se rechargent après déverrouillage, même si le navigateur n’a pas pu mémoriser la clé.
- La déconnexion s’applique à tous les onglets de la même session. Un message vous avertit si elle n’est pas confirmée.
- NestorCut redemande le solde Free au lancement d’un calcul, après une annulation ou un échec. Si le serveur ne répond pas, le compteur conserve la dernière valeur connue.
- NestorCut limite les nouvelles tentatives en cas de blocage et conserve le plan déjà vérifié si un essai supplémentaire échoue.
- Sur les navigateurs compatibles, les onglets se coordonnent pour éviter les calculs en double et relayer les annulations confirmées.
- Fermer la vue DXF pendant le chargement ne déclenche plus de fausse alerte de lecture.

*EN*

- Compare the same order across two or three rectangular sheet sizes. Adjust prices without rerunning the calculations and see how many sheets to buy.
- Open the layout option used to price each size and see the difference from the lowest cost to the nearest cent.
- The comparison shows the time allowed for the search and the elapsed time, including waiting and preparation. Sheet sizes are left unranked if the time limits differ.
- The sheet count estimate shows the footprint with spacing and assumes 85% sheet utilization. With hole filling enabled, it can account for small parts that fit inside openings.
- On startup, the **Choose files** button stays disabled until the importer is ready.
- After import, the project title and the project list show the same name. The SheetCam `.job` filename takes priority.
- After a new nesting run, each SheetCam `.job` uses the dimensions of its rectangular sheet if the source file uses origin 6, `X1=0`, `Y1=0`, positive axes and `isPolygon=0`.
- When you import a `.job`, NestorCut warns you if any keepout corner coordinate is nonzero. Nesting ignores this zone. Check it in SheetCam before cutting.
- Move parts between sheets on a copy of the layout and optimise around locked parts.
- The ZIP you download from the report contains the DXF files for the option on screen, even when you’re viewing an edited copy. The same download limits apply.
- Review cut, mark and information layers when importing a DXF. Marks follow each part through to export. Information layers are omitted from the DXF.
- DXF exports in millimetres preserve rectangle coordinates more accurately when you move parts in 0.001 mm increments and rotate them in quarter turns.
- With zero spacing, NestorCut preserves sharp tips and hole edges more accurately. The DXF check is better at distinguishing contact from overlap between polygonal parts.
- For rectangular sheets, new reports correct cases where the offcut was overestimated or underestimated. The ≈ symbol marks approximate dimensions.
- The `.nestorcut` file saves drawings and settings without placement locks. Download results separately before signing out.
- When you open a `.nestorcut` file, NestorCut checks that your browser has saved the imported sheets.
- NestorCut tightens access checks on each project’s files and reports local save failures. Only confirmed layouts can be used as a reference or edited on a copy.
- If the server’s reply is lost, NestorCut checks whether a confirmed layout is available in this browser.
- An interrupted start can reserve one run from your Free allowance for 10 minutes even if no job was created. After that, reopen the project’s results or start a new job to reclaim it.
- Archived result previews reload when you unlock the archive, even if your browser couldn’t save the key.
- Signing out ends your session in every tab that uses it. NestorCut warns you if it can’t confirm that you’ve signed out.
- NestorCut checks your remaining Free allowance when you start a calculation and after a cancellation or failure. If the server doesn’t respond, the counter keeps showing the last known value.
- NestorCut limits retries if a calculation stalls and keeps the verified layout if an additional attempt fails.
- In supported browsers, tabs coordinate to avoid running the same job twice and to share confirmed cancellations.
- Closing the DXF viewer while it loads no longer triggers a false error message.

*PT*

- Compare o mesmo pedido em dois ou três formatos de chapa retangular. Ajuste os preços sem refazer os cálculos e veja quantas chapas comprar.
- Abra a opção usada no cálculo do custo de cada formato e confira a diferença em relação ao menor custo, com precisão de centavos.
- A comparação mostra o tempo reservado para a busca e o tempo decorrido, incluindo espera e preparação. Se os tempos reservados forem diferentes, os formatos ficam sem classificação.
- A estimativa do número de chapas mostra a área com espaçamento e adota um aproveitamento de 85%. Com o preenchimento de furos ativado, pode considerar peças pequenas que cabem nas aberturas.
- Na inicialização, o botão **Escolher arquivos** fica desativado até que seja possível importar os desenhos.
- Após a importação, o título do projeto e a lista de projetos mostram o mesmo nome. O nome do arquivo `.job` do SheetCam tem prioridade.
- Após um novo cálculo, cada `.job` do SheetCam usa as dimensões da respectiva chapa retangular se o arquivo original tiver origem 6, `X1=0`, `Y1=0`, eixos positivos e `isPolygon=0`.
- Ao importar um `.job`, o NestorCut avisa se alguma coordenada dos cantos da zona de exclusão for diferente de zero. O cálculo não reserva essa área. Confira a zona no SheetCam antes de cortar.
- Em uma cópia do plano, mova peças entre chapas e otimize o encaixe ao redor das peças bloqueadas.
- O ZIP baixado pelo relatório reúne os arquivos DXF da opção exibida, mesmo quando você visualiza uma cópia editada. Os limites de download continuam os mesmos.
- Ao importar um DXF, confira as camadas de corte, marcação e informação. As marcações acompanham cada peça na exportação. As camadas de informação ficam fora do DXF.
- A exportação DXF em milímetros preserva melhor a posição dos retângulos deslocados em passos de 0,001 mm e girados em intervalos de 90°.
- Com espaçamento zero, o NestorCut preserva melhor as pontas das peças e as bordas dos furos. A verificação do DXF distingue melhor o simples contato da sobreposição entre peças poligonais.
- Em chapas retangulares, os novos relatórios corrigem casos em que o tamanho do retalho era superestimado ou subestimado. O símbolo ≈ indica medidas aproximadas.
- O arquivo `.nestorcut` salva desenhos e configurações sem os bloqueios de posição. Baixe os resultados separadamente antes de sair da conta.
- Ao abrir um arquivo `.nestorcut`, o NestorCut verifica se o navegador salvou as chapas importadas.
- O NestorCut reforça o controle de acesso aos arquivos de cada projeto e avisa se não conseguir salvar os dados no navegador. Só planos confirmados podem servir de referência ou ser editados em uma cópia.
- Se a resposta do servidor se perder, o NestorCut verifica se o plano confirmado está disponível neste navegador.
- Se o processo for interrompido antes da criação do cálculo, uma unidade da cota do plano Free pode ficar reservada por 10 minutos. Depois desse prazo, reabra os resultados do projeto ou inicie um novo cálculo para recuperá-la.
- Ao desbloquear os resultados arquivados, as prévias são recarregadas mesmo que o navegador não tenha conseguido salvar a chave.
- Ao sair da conta, você encerra a mesma sessão em todas as abas. O NestorCut avisa se não conseguir confirmar a saída.
- O NestorCut consulta o saldo do plano Free ao iniciar um cálculo e após um cancelamento ou uma falha. Se o servidor não responder, o contador mantém o último valor conhecido.
- O NestorCut limita as novas tentativas se o cálculo travar e mantém o plano já verificado se uma tentativa adicional falhar.
- Nos navegadores compatíveis, as abas se coordenam para evitar cálculos em duplicidade e comunicar cancelamentos confirmados.
- Fechar o visualizador DXF durante o carregamento não gera mais um falso alerta de leitura.

*IT*

- Confronta lo stesso ordine su due o tre formati di lamiera rettangolare. Modifica i prezzi senza ripetere i calcoli e verifica quante lamiere acquistare.
- Apri la variante usata per calcolare il costo di ogni formato e verifica la differenza rispetto al costo minimo al centesimo.
- Il confronto mostra il tempo assegnato alla ricerca e il tempo trascorso, compresi attesa e preparazione. Se i tempi assegnati sono diversi, i formati non vengono classificati.
- La stima del numero di lamiere mostra l’ingombro con spaziatura e ipotizza un riempimento dell’85%. Con il riempimento dei fori attivo, può tenere conto dei pezzi piccoli che entrano nelle aperture.
- All’avvio, il pulsante **Scegli file** resta disattivato finché non è possibile importare i disegni.
- Dopo l’importazione, il titolo del progetto e l’elenco dei progetti mostrano lo stesso nome. Ha la precedenza il nome del file `.job` di SheetCam.
- Dopo un nuovo calcolo, ogni `.job` di SheetCam riporta le dimensioni della relativa lamiera rettangolare se il file originale usa l’origine 6, `X1=0`, `Y1=0`, assi positivi e `isPolygon=0`.
- Quando importi un `.job`, NestorCut ti avvisa se una coordinata dei vertici della zona di esclusione è diversa da zero. Il calcolo non tiene conto di questa zona. Controllala in SheetCam prima di tagliare.
- Su una copia del piano, sposta i pezzi tra le lamiere e ottimizza il piazzamento attorno ai pezzi bloccati.
- Lo ZIP scaricato dal rapporto contiene i file DXF dell’opzione visualizzata, anche quando si tratta di una copia modificata. I limiti di download restano invariati.
- Quando importi un DXF, verifica i livelli di taglio, marcatura e informazione. Le marcature seguono ogni pezzo all’esportazione. I livelli informativi sono esclusi dal DXF.
- L’esportazione DXF in millimetri conserva con maggiore precisione la posizione dei rettangoli spostati a passi di 0,001 mm e ruotati di multipli di 90°.
- Con distanza zero, NestorCut conserva meglio le punte dei pezzi e i bordi dei fori. Il controllo del DXF distingue meglio il semplice contatto dalla sovrapposizione tra pezzi poligonali.
- Per le lamiere rettangolari, i nuovi rapporti correggono i casi in cui le dimensioni del ritaglio erano sovrastimate o sottostimate. Il simbolo ≈ indica misure approssimative.
- Il file `.nestorcut` salva disegni e impostazioni senza i blocchi di posizione. Scarica i risultati separatamente prima di uscire dall’account.
- Quando apri un file `.nestorcut`, NestorCut verifica che il browser abbia salvato le lamiere importate.
- NestorCut rafforza i controlli di accesso ai file di ogni progetto e segnala gli errori di salvataggio locale. Solo i piani confermati possono servire da riferimento o essere modificati su una copia.
- Se la risposta del server va persa, NestorCut verifica se il piano confermato è disponibile in questo browser.
- Se l’avvio si interrompe prima che venga creato il calcolo, un’unità della quota del piano Free può restare riservata per 10 minuti. Trascorso questo tempo, riapri i risultati del progetto o avvia un nuovo calcolo per recuperarla.
- Quando sblocchi i risultati archiviati, le anteprime si ricaricano anche se il browser non ha potuto memorizzare la chiave.
- La disconnessione vale per tutte le schede della stessa sessione. NestorCut ti avvisa se non riesce a confermarla.
- NestorCut verifica quanti calcoli restano nel piano Free all’avvio di un calcolo e dopo un annullamento o un errore. Se il server non risponde, il contatore mostra l’ultimo valore noto.
- NestorCut limita i tentativi in caso di blocco e conserva il piano già verificato se un ulteriore tentativo non riesce.
- Nei browser compatibili, le schede si coordinano per evitare di eseguire due volte lo stesso calcolo e per comunicare gli annullamenti confermati.
- La chiusura del visualizzatore DXF durante il caricamento non genera più un falso errore di lettura.

*DE*

- Vergleichen Sie denselben Auftrag auf zwei oder drei rechteckigen Blechformaten. Ändern Sie Preise ohne erneute Berechnung der Verschachtelung und prüfen Sie, wie viele Bleche Sie zukaufen müssen.
- Öffnen Sie für jedes Format die kalkulierte Variante. Der Vergleich zeigt den Abstand zu den niedrigsten Kosten auf den Cent genau.
- Sie sehen die vorgesehene Suchzeit und die verstrichene Zeit einschließlich Wartezeit und Vorbereitung. Bei unterschiedlichen Zeitvorgaben entfällt die Rangfolge.
- Die Schätzung des Blechbedarfs zeigt den Flächenbedarf mit Abstand und geht von 85 % Auslastung aus. Wenn Sie das Belegen von Aussparungen aktivieren, kann sie kleine Teile berücksichtigen, die in diese Öffnungen passen.
- Beim Start bleibt **Dateien auswählen** deaktiviert, bis der Import bereit ist.
- Nach dem Import zeigen Projekttitel und Projektliste denselben Namen an. Der Name der SheetCam-Datei (`.job`) hat Vorrang.
- Nach einer neuen Berechnung übernimmt jede SheetCam-Datei (`.job`) die Maße des jeweiligen rechteckigen Blechs, wenn die Quelldatei Ursprung 6, `X1=0`, `Y1=0`, positive Achsen und `isPolygon=0` verwendet.
- Beim Import einer `.job`-Datei warnt NestorCut, wenn eine Eckkoordinate der Sperrzone von null abweicht. Die Berechnung berücksichtigt diese Zone nicht. Prüfen Sie sie vor dem Schneiden in SheetCam.
- Verschieben Sie in einer Plankopie Teile zwischen Blechen und optimieren Sie die Anordnung um gesperrte Teile herum.
- Die ZIP-Datei aus dem Bericht enthält die DXF-Dateien der angezeigten Variante, auch wenn Sie eine bearbeitete Kopie ansehen. Die Downloadbeschränkungen bleiben unverändert.
- Prüfen Sie beim DXF-Import die Layer für Schnitt, Markierung und Information. Markierungen folgen beim Export dem jeweiligen Teil. Informationslayer entfallen in der DXF-Datei.
- Beim DXF-Export in Millimetern bleiben die Koordinaten von Rechtecken genauer erhalten, wenn Sie die Teile in Schritten von 0,001 mm verschieben und in 90°-Schritten drehen.
- Bei einem Abstand von 0 mm bleiben Spitzen und Lochränder besser erhalten. Die DXF-Prüfung unterscheidet bei polygonalen Teilen genauer zwischen Berührung und Überlappung.
- Bei rechteckigen Blechen wurde das Restblech teils zu groß, teils zu klein angegeben. Die neuen Berichte korrigieren diese Schätzungen. Das Zeichen ≈ kennzeichnet ungefähre Maße.
- Die `.nestorcut`-Datei speichert Zeichnungen und Einstellungen ohne Positionssperren. Laden Sie die Ergebnisse vor dem Abmelden separat herunter.
- Beim Öffnen einer `.nestorcut`-Datei prüft NestorCut, ob der Browser die importierten Bleche gespeichert hat.
- NestorCut prüft den Zugriff auf die Projektdateien strenger und meldet Fehler beim lokalen Speichern. Nur bestätigte Pläne lassen sich als Vorlage nutzen oder in einer Kopie bearbeiten.
- Geht die Serverantwort verloren, prüft NestorCut, ob der bestätigte Plan in diesem Browser verfügbar ist.
- Wird der Start unterbrochen, bevor die Berechnung angelegt ist, kann eine Einheit Ihres Free-Kontingents 10 Minuten lang reserviert bleiben. Öffnen Sie danach die Projektergebnisse erneut oder starten Sie eine neue Berechnung, um die Einheit zurückzuerhalten.
- Nach dem Entsperren werden die Vorschaubilder der archivierten Ergebnisse neu geladen, auch wenn der Browser den Schlüssel nicht speichern konnte.
- Die Abmeldung gilt für alle Tabs derselben Sitzung. NestorCut weist Sie darauf hin, wenn die Abmeldung nicht bestätigt werden kann.
- NestorCut fragt beim Start einer Berechnung und nach einem Abbruch oder Fehler das verbleibende Free-Kontingent ab. Antwortet der Server nicht, zeigt der Zähler weiterhin den letzten bekannten Wert an.
- Wenn eine Berechnung hängen bleibt, begrenzt NestorCut die Zahl der Versuche. Scheitert ein weiterer Versuch, bleibt der bereits geprüfte Plan erhalten.
- In unterstützten Browsern stimmen sich die Tabs ab, um doppelte Berechnungen zu vermeiden und bestätigte Abbrüche weiterzugeben.
- Wenn Sie die DXF-Ansicht während des Ladens schließen, erscheint keine falsche Fehlermeldung mehr.

*ES*

- Compara el mismo pedido en dos o tres formatos de chapa rectangular. Ajusta los precios sin repetir los cálculos y consulta cuántas chapas comprar.
- Abre la opción utilizada para calcular el coste de cada formato y consulta la diferencia respecto al coste mínimo con precisión de un céntimo.
- La comparación muestra el tiempo asignado a la búsqueda y el tiempo transcurrido, incluidas la espera y la preparación. Si los tiempos asignados son distintos, los formatos quedan sin clasificar.
- La estimación del número de chapas muestra la superficie con separación y toma como referencia un aprovechamiento del 85 %. Si activas el relleno de agujeros, puede tener en cuenta las piezas pequeñas que caben en las aberturas.
- Al iniciar la aplicación, el botón **Elegir archivos** permanece desactivado hasta que la importación esté lista.
- Tras la importación, el título del proyecto y la lista de proyectos muestran el mismo nombre. Tiene prioridad el nombre del archivo `.job` de SheetCam.
- Tras un nuevo cálculo, cada `.job` de SheetCam recoge las dimensiones de su chapa rectangular si el archivo original usa el origen 6, `X1=0`, `Y1=0`, ejes positivos e `isPolygon=0`.
- Al importar un `.job`, NestorCut te avisa si alguna coordenada de las esquinas de la zona de exclusión es distinta de cero. El cálculo no reserva esa zona. Revísala en SheetCam antes de cortar.
- En una copia del plano, mueve piezas entre chapas y optimiza la distribución alrededor de las piezas bloqueadas.
- El ZIP que descargas desde el informe contiene los archivos DXF de la opción visible, incluso cuando estás viendo una copia editada. Se mantienen los mismos límites de descarga.
- Al importar un DXF, revisa las capas de corte, marcado e información. Las marcas acompañan a cada pieza al exportar. Las capas de información quedan fuera del DXF.
- Al exportar un DXF en milímetros, se conservan con mayor precisión las coordenadas de los rectángulos desplazados en pasos de 0,001 mm y girados en incrementos de 90°.
- Con separación cero, NestorCut conserva mejor las puntas de las piezas y los bordes de los agujeros. La comprobación del DXF distingue mejor el simple contacto del solapamiento entre piezas poligonales.
- En chapas rectangulares, los nuevos informes corrigen casos en los que se sobreestimaba o subestimaba el tamaño del sobrante. El signo ≈ indica medidas aproximadas.
- El archivo `.nestorcut` guarda los dibujos y ajustes sin los bloqueos de posición. Descarga los resultados por separado antes de cerrar sesión.
- Al abrir un archivo `.nestorcut`, NestorCut comprueba que el navegador haya guardado las chapas importadas.
- NestorCut refuerza el control de acceso a los archivos de cada proyecto y avisa si falla el guardado local. Solo los planos confirmados pueden servir de referencia o editarse en una copia.
- Si se pierde la respuesta del servidor, NestorCut comprueba si el plano confirmado está disponible en este navegador.
- Si el proceso se interrumpe antes de crear el cálculo, puede quedar reservada una unidad del cupo del plan Free durante 10 minutos. Pasado ese tiempo, vuelve a abrir los resultados del proyecto o inicia otro cálculo para recuperarla.
- Al desbloquear los resultados archivados, las vistas previas se vuelven a cargar aunque el navegador no haya podido guardar la clave.
- El cierre de sesión se aplica a todas las pestañas de la misma sesión. NestorCut te avisa si no puede confirmarlo.
- NestorCut consulta el saldo del plan Free al iniciar un cálculo y tras una cancelación o un fallo. Si el servidor no responde, el contador sigue mostrando el último valor conocido.
- NestorCut limita los reintentos si el cálculo se bloquea y conserva el plano ya verificado si falla un intento adicional.
- En los navegadores compatibles, las pestañas se coordinan para evitar cálculos duplicados y comunicar las cancelaciones confirmadas.
- Cerrar el visor DXF durante la carga ya no provoca falsas alertas de lectura.

## V0.9.46

*FR*

- Au-delà de 30 pièces, NestorCut peut désormais répéter un emboîtement sur une même tôle et d’une tôle à l’autre, en respectant les quantités et les rotations autorisées.
- Quand le stock semble insuffisant, NestorCut peut vérifier si un motif répété permet de placer toute la commande.
- Pour les séries mixtes, NestorCut associe les contours complémentaires et tente de regrouper les pièces des tôles peu remplies pour économiser de la matière.
- Sur certaines grandes séries, le navigateur peut livrer plus vite un plan dense après vérification des quantités, des jeux et des fichiers DXF.

*EN*

- For batches of more than 30 parts, NestorCut can now repeat an interlocking pattern on one sheet and across several sheets, respecting quantities and allowed rotations.
- When stock appears insufficient, NestorCut can check whether a repeating pattern fits the whole order.
- For mixed batches, NestorCut pairs complementary shapes and tries to consolidate parts from sparsely filled sheets to save material.
- For some large batches, the browser can deliver a dense layout sooner after checking quantities, clearances and DXF files.

*PT*

- Em lotes com mais de 30 peças, o NestorCut já pode repetir um padrão de encaixe na mesma chapa e em várias chapas, respeitando as quantidades e as rotações permitidas.
- Quando o stock parece insuficiente, o NestorCut pode verificar se um padrão repetido permite colocar todas as peças da encomenda.
- Nos lotes mistos, o NestorCut combina contornos complementares e tenta reagrupar as peças das chapas pouco preenchidas para poupar material.
- Em alguns lotes grandes, o navegador pode apresentar mais cedo uma disposição compacta após verificar as quantidades, as folgas e os ficheiros DXF.

*IT*

- Per lotti di oltre 30 pezzi, NestorCut può ora ripetere uno schema di incastro sulla stessa lamiera e su più lamiere, rispettando le quantità e le rotazioni consentite.
- Quando le scorte sembrano insufficienti, NestorCut può verificare se uno schema ripetuto permette di collocare tutti i pezzi dell’ordine.
- Nei lotti misti, NestorCut abbina profili complementari e prova a raggruppare i pezzi delle lamiere poco utilizzate per risparmiare materiale.
- Per alcuni lotti di grandi dimensioni, il browser può fornire prima una disposizione compatta dopo aver verificato le quantità, le distanze e i file DXF.

*DE*

- Bei mehr als 30 Teilen kann NestorCut jetzt ineinandergreifende Muster auf einem Blech und über mehrere Bleche hinweg wiederholen. Stückzahlen und zulässige Drehwinkel bleiben gewahrt.
- Wenn der Blechvorrat knapp erscheint, kann NestorCut prüfen, ob sich mit einem wiederholten Muster alle Teile des Auftrags platzieren lassen.
- Bei gemischten Serien kombiniert NestorCut passende Konturen und versucht, Teile von wenig belegten Blechen zusammenzulegen, um Material zu sparen.
- Bei manchen großen Serien kann der Browser nach der Prüfung von Stückzahlen, Abständen und DXF-Dateien eine dichte Anordnung schneller bereitstellen.

*ES*

- En lotes de más de 30 piezas, NestorCut ya puede repetir un patrón de encaje en una misma chapa y en varias chapas, respetando las cantidades y los giros permitidos.
- Cuando las existencias parecen insuficientes, NestorCut puede comprobar si un patrón repetido permite colocar todas las piezas del pedido.
- En lotes mixtos, NestorCut combina contornos complementarios e intenta reagrupar las piezas de las chapas poco aprovechadas para ahorrar material.
- En algunos lotes grandes, el navegador puede entregar antes una distribución compacta tras comprobar las cantidades, las separaciones y los archivos DXF.

## V0.9.45

*FR*

- À quantités fixes, dès qu’un plan complet est disponible, choisissez « Terminer avec le meilleur plan » pour lancer les contrôles de coupe sans attendre la fin de la recherche.
- Si le premier plan échoue au contrôle du DXF, NestorCut peut vérifier d’autres plans complets déjà trouvés.
- Pour les lots de 30 pièces maximum sur un seul format de tôle rectangulaire en stock limité, NestorCut essaie de redistribuer les pièces pour économiser une tôle.
- Les pièces à décrochements ou à biseaux complémentaires peuvent s’emboîter en respectant le jeu et les rotations autorisées pour chaque pièce.

*EN*

- For fixed quantities, choose “Finish with best layout” as soon as a complete layout is available to start the cutting checks without waiting for the search to end.
- If the first layout fails the DXF check, NestorCut can check other complete layouts it has already found.
- For batches of up to 30 parts with a limited stock of rectangular sheets in one size, NestorCut tries to rearrange parts across sheets to save a sheet.
- Parts with matching steps or sloping edges can fit together while keeping the required gap and respecting each part’s allowed rotations.

*PT*

- Com quantidades fixas, assim que houver uma disposição completa, escolha «Concluir com a melhor disposição» para iniciar as verificações de corte sem esperar pelo fim da pesquisa.
- Se a primeira disposição falhar na verificação do DXF, o NestorCut pode verificar outras disposições completas já encontradas.
- Para lotes de até 30 peças com um stock limitado de chapas retangulares de um único formato, o NestorCut tenta redistribuir as peças para poupar uma chapa.
- As peças com recortes em degrau ou arestas inclinadas complementares podem encaixar entre si, respeitando a folga e as rotações permitidas para cada peça.

*IT*

- Con quantità fisse, appena è disponibile una disposizione completa, scegli «Termina con la disposizione migliore» per avviare i controlli di taglio senza attendere la fine della ricerca.
- Se la prima disposizione non supera il controllo del DXF, NestorCut può verificare altre disposizioni complete già trovate.
- Per lotti fino a 30 pezzi con una scorta limitata di lamiere rettangolari di un unico formato, NestorCut prova a ridistribuire i pezzi per risparmiare una lamiera.
- I pezzi con gradini o bordi inclinati complementari possono incastrarsi rispettando la distanza richiesta e le rotazioni consentite per ogni pezzo.

*DE*

- Bei festen Stückzahlen können Sie mit „Mit bester Anordnung abschließen“ die Schnittprüfung starten, sobald eine vollständige Anordnung vorliegt und die Suche noch läuft.
- Besteht die erste Anordnung die DXF-Prüfung nicht, kann NestorCut weitere bereits gefundene vollständige Anordnungen prüfen.
- Bei bis zu 30 Teilen und einem begrenzten Vorrat an rechteckigen Blechen eines Formats versucht NestorCut, die Teile so umzuverteilen, dass ein Blech eingespart wird.
- Teile mit passenden Stufen oder schrägen Kanten können ineinandergreifen. Dabei bleiben der vorgegebene Abstand und die zulässigen Drehwinkel jedes Teils gewahrt.

*ES*

- Con cantidades fijas, en cuanto haya una distribución completa, elige «Finalizar con la mejor distribución» para iniciar las comprobaciones de corte sin esperar a que termine la búsqueda.
- Si la primera distribución no supera la comprobación del DXF, NestorCut puede comprobar otras distribuciones completas que ya ha encontrado.
- Para lotes de hasta 30 piezas con existencias limitadas de chapas rectangulares de un solo formato, NestorCut intenta redistribuir las piezas para ahorrar una chapa.
- Las piezas con escalones o bordes inclinados complementarios pueden encajar entre sí respetando la separación y los giros permitidos para cada pieza.

## V0.9.44

*FR*

- Dans le rapport, repérez les deux contours les plus proches et vérifiez séparément le jeu entre les pièces et la distance au bord de la tôle.
- Pour les lots de pièces percées, NestorCut essaie de loger les petites pièces dans les ouvertures avant de passer à une deuxième tôle.
- Déverrouillez vos archives et retrouvez les quantités et réglages de vos copies. Sur petit écran, la chute disponible est plus lisible.
- Le navigateur libère plus tôt la mémoire des recherches terminées, notamment sur les postes qui en lancent peu à la fois.

*EN*

- Find the two closest contours in the report and check the gap between parts separately from the distance to the sheet edge.
- For batches of parts with holes, NestorCut tries to fit smaller parts into the openings before starting a second sheet.
- Unlock your archives and recover the quantities and settings saved with your copies. Offcut dimensions are easier to read on small screens.
- The browser frees memory from completed searches sooner, especially on computers that run only a few searches at a time.

*PT*

- Localize os dois contornos mais próximos no relatório e verifique em separado a folga entre peças e a distância à borda da chapa.
- Nos lotes de peças com furos, o NestorCut tenta encaixar as peças pequenas nas aberturas antes de passar a uma segunda chapa.
- Desbloqueie os seus arquivos e recupere as quantidades e definições das suas cópias. As dimensões da sobra são mais legíveis em ecrãs pequenos.
- O navegador liberta mais cedo a memória das pesquisas concluídas, sobretudo em computadores que executam poucas pesquisas em simultâneo.

*IT*

- Individua nel rapporto i due contorni più vicini e verifica separatamente la distanza tra i pezzi e quella dal bordo della lamiera.
- Per i lotti di pezzi forati, NestorCut prova a inserire i pezzi piccoli nelle aperture prima di passare a una seconda lamiera.
- Sblocca gli archivi e ritrova le quantità e le impostazioni delle copie. Le dimensioni dello sfrido sono più leggibili sugli schermi piccoli.
- Il browser libera prima la memoria delle ricerche concluse, soprattutto sui computer che eseguono poche ricerche alla volta.

*DE*

- Finden Sie im Bericht die beiden nächstgelegenen Konturen und prüfen Sie den Teileabstand und den Abstand zum Blechrand getrennt.
- Bei Teilen mit Ausschnitten versucht NestorCut, kleinere Teile in den Öffnungen unterzubringen, bevor ein zweites Blech verwendet wird.
- Entsperren Sie Ihre Archive und rufen Sie die Stückzahlen und Einstellungen Ihrer Kopien ab. Auf kleinen Bildschirmen sind die Restmaße besser lesbar.
- Der Browser gibt den Speicher abgeschlossener Suchläufe früher frei, besonders auf Rechnern mit wenigen gleichzeitigen Suchläufen.

*ES*

- Localiza en el informe los dos contornos más próximos y comprueba por separado la separación entre piezas y la distancia al borde de la chapa.
- En lotes de piezas perforadas, NestorCut intenta colocar las piezas pequeñas en los huecos antes de pasar a una segunda chapa.
- Desbloquea tus archivos y recupera las cantidades y ajustes de tus copias. Las dimensiones del retal se leen mejor en pantallas pequeñas.
- El navegador libera antes la memoria de las búsquedas finalizadas, sobre todo en equipos que ejecutan pocas búsquedas a la vez.

## V0.9.43

*FR*

- Importez une liste de fabrication CSV et vérifiez les nouvelles quantités avant de les appliquer au projet.
- Repérez les doublons, les intersections et les contours ouverts dans un DXF. Essayez les corrections proposées sur une copie.
- Les arcs de polyligne sont désormais convertis en arcs de coupe avant le placement. Pour les anciens résultats concernés, relancez le calcul avant de télécharger les fichiers.
- Sur une tôle rectangulaire à quantités fixes, déplacez et verrouillez des pièces, puis réoptimisez les autres. Le navigateur conserve une copie par option et le placement initial.

*EN*

- Import a CSV parts list and check the new quantities before applying them to your project.
- Locate duplicates, intersections and open contours in a DXF. Try the suggested fixes on a copy.
- Polyline arcs are now converted to cutting arcs before nesting. For affected older results, run the calculation again before downloading the files.
- With fixed quantities on a rectangular sheet, move and lock individual parts, then repack the rest. Your browser keeps one edited copy per option alongside the original layout.

*PT*

- Importe uma lista de produção em CSV e confira as novas quantidades antes de as aplicar ao projeto.
- Localize duplicados, interseções e contornos abertos num DXF. Experimente as correções sugeridas numa cópia.
- Os arcos de polilinhas são agora convertidos em arcos de corte antes do cálculo. Para resultados antigos afetados, volte a calcular antes de descarregar os ficheiros.
- Com quantidades fixas numa chapa retangular, mova e bloqueie peças individuais e reorganize as restantes. O navegador guarda uma cópia por opção e a disposição inicial.

*IT*

- Importa una lista di produzione CSV e controlla le nuove quantità prima di applicarle al progetto.
- Individua duplicati, intersezioni e contorni aperti in un DXF. Prova le correzioni suggerite su una copia.
- Gli archi delle polilinee vengono ora convertiti in archi di taglio prima del nesting. Per i risultati precedenti interessati, ripeti il calcolo prima di scaricare i file.
- Con quantità fisse su una lamiera rettangolare, sposta e blocca i singoli pezzi, poi riottimizza gli altri. Il browser conserva una copia per opzione e la disposizione originale.

*DE*

- Importieren Sie eine CSV-Stückliste und prüfen Sie die neuen Mengen, bevor Sie sie ins Projekt übernehmen.
- Finden Sie Duplikate, Überschneidungen und offene Konturen in einer DXF-Datei. Testen Sie die vorgeschlagenen Korrekturen an einer Kopie.
- Polylinienbögen werden vor dem Schachteln in Schnittbögen umgewandelt. Berechnen Sie betroffene ältere Ergebnisse vor dem Herunterladen erneut.
- Bei festen Mengen auf einem Rechteckblech können Sie einzelne Teile verschieben und sperren und den Rest neu anordnen. Der Browser speichert je Variante eine Kopie und die ursprüngliche Anordnung.

*ES*

- Importa una lista de fabricación en CSV y comprueba las nuevas cantidades antes de aplicarlas al proyecto.
- Localiza duplicados, intersecciones y contornos abiertos en un DXF. Prueba las correcciones sugeridas en una copia.
- Los arcos de polilínea se convierten en arcos de corte antes del anidado. Para los resultados anteriores afectados, repite el cálculo antes de descargar los archivos.
- Con cantidades fijas en una chapa rectangular, mueve y bloquea piezas individuales y vuelve a optimizar las demás. El navegador conserva una copia por opción y la distribución original.

## V0.9.40

*FR*

- Pour chaque référence, gardez les réglages de rotation du projet, imposez un angle fixe ou choisissez les angles autorisés. Le réglage vaut pour toutes les copies de la fiche.
- Après avoir modifié les quantités, relancez l’optimisation en un clic. Dans le même navigateur, comparez les deux dernières commandes et retrouvez le plan précédent.
- NestorCut accélère les vérifications entre pièces. Avec un jeu nul, il peut aussi resserrer certains assemblages de pièces polygonales.

*EN*

- For each part number, keep the project’s rotation settings, lock the part at one angle or choose the allowed angles. The setting applies to all copies of that part.
- After changing quantities, run the optimization again in one click. In the same browser, compare the last two orders and reopen the previous layout.
- NestorCut checks for overlaps faster. With the gap set to zero, it can also pack some combinations of polygonal parts more tightly.

*PT*

- Para cada referência, mantenha as configurações de rotação do projeto, fixe um ângulo ou escolha os ângulos permitidos. A configuração vale para todas as cópias da ficha.
- Depois de alterar as quantidades, refaça a otimização com um clique. No mesmo navegador, compare os dois últimos pedidos e reabra o plano anterior.
- O NestorCut verifica sobreposições mais rápido. Com o espaçamento em zero, também pode agrupar algumas combinações de peças poligonais de forma mais compacta.

*IT*

- Per ogni codice pezzo, mantieni le impostazioni di rotazione del progetto, fissa un angolo o scegli gli angoli consentiti. L’impostazione vale per tutte le copie della scheda.
- Dopo aver modificato le quantità, riavvia l’ottimizzazione con un clic. Nello stesso browser puoi confrontare gli ultimi due ordini e riaprire il piano precedente.
- NestorCut verifica più rapidamente le sovrapposizioni. Con la distanza tra i pezzi impostata a zero, può anche disporre alcune combinazioni di pezzi poligonali in modo più compatto.

*DE*

- Übernehmen Sie für jede Teilenummer die Dreheinstellungen des Projekts, legen Sie einen festen Winkel fest oder wählen Sie die zulässigen Winkel aus. Die Einstellung gilt für alle Exemplare des Teils.
- Nach einer Mengenänderung starten Sie die Optimierung mit einem Klick erneut. Im selben Browser können Sie die letzten beiden Aufträge vergleichen und den vorherigen Schnittplan wieder öffnen.
- NestorCut prüft schneller, ob sich Teile überlappen. Bei einem Teileabstand von null kann es bestimmte Kombinationen von Vielecken auch dichter anordnen.

*ES*

- Para cada referencia, conserva los ajustes de giro del proyecto, fija un ángulo o elige los ángulos permitidos. El ajuste se aplica a todas las copias de la ficha.
- Tras cambiar las cantidades, vuelve a optimizar con un clic. En el mismo navegador puedes comparar los dos últimos pedidos y volver a abrir el plano anterior.
- NestorCut comprueba los solapamientos más rápido. Con la separación a cero, también puede agrupar algunas combinaciones de piezas poligonales de forma más compacta.

## V0.9.39

*FR*

- Si une pièce ne trouve pas sa place, NestorCut peut indiquer combien il manque en largeur ou en hauteur et proposer une rotation à vérifier. Vous gardez la main sur les réglages.
- En placement libre, les pièces percées identiques s’alignent plus régulièrement avec les petites pièces logées dans leurs trous. Les petites pièces restantes peuvent se ranger en bandes.
- Pour les contours en segments droits, NestorCut vérifie le jeu affiché sur les tracés de coupe.
- Le moteur reconnaît certains assemblages sans chute et peut comparer plusieurs placements de départ pour les séries de barres longues.

*EN*

- If a part cannot be placed, NestorCut can show how much extra width or height it needs and suggest a rotation to check. You decide whether to change the settings.
- In free nesting, identical parts with holes line up more evenly, keeping the smaller parts inside their holes. Remaining small parts can form neat rows.
- For outlines made of straight segments, NestorCut checks the displayed gap against the cutting paths.
- The engine recognizes some layouts that leave no scrap and can compare several starting layouts for batches of long bars.

*PT*

- Se uma peça não couber, o NestorCut pode indicar quanto falta na largura ou na altura e sugerir uma rotação para você verificar. Você decide se altera as configurações.
- Na disposição livre, as peças idênticas com furos ficam mais alinhadas e mantêm as peças menores dentro dos furos. As peças pequenas restantes podem formar fileiras.
- Para contornos formados por segmentos retos, o NestorCut confere o espaçamento exibido com base nos traçados de corte.
- O motor reconhece algumas disposições sem sobras e pode comparar várias disposições iniciais para lotes de barras longas.

*IT*

- Se un pezzo non trova posto, NestorCut può indicare quanto manca in larghezza o in altezza e suggerire una rotazione da verificare. Decidi tu se modificare le impostazioni.
- Nella disposizione libera, i pezzi forati identici si allineano meglio e mantengono i pezzi più piccoli nei fori. I pezzi piccoli rimanenti possono disporsi in file.
- Per i contorni formati da segmenti rettilinei, NestorCut verifica la distanza visualizzata sui tracciati di taglio.
- Il motore riconosce alcune disposizioni senza sfridi e può confrontare diverse disposizioni iniziali per i lotti di barre lunghe.

*DE*

- Wenn ein Teil keinen Platz findet, kann NestorCut die fehlende Breite oder Höhe anzeigen und eine Drehung zur Prüfung vorschlagen. Sie entscheiden, ob Sie die Einstellungen ändern.
- Beim freien Verschachteln richtet NestorCut identische Teile mit Aussparungen gleichmäßiger aus. Kleine Teile bleiben in den Aussparungen. Die übrigen Kleinteile lassen sich in Reihen anordnen.
- Bei Konturen aus geraden Strecken prüft NestorCut den angezeigten Abstand anhand der Schnittlinien.
- Die Software erkennt bestimmte Anordnungen ohne Verschnitt und kann bei Serien langer Stäbe mehrere Ausgangsanordnungen vergleichen.

*ES*

- Si una pieza no encuentra sitio, NestorCut puede indicar cuánto falta de ancho o de alto y sugerir un giro que puedes comprobar. Tú decides si cambias los ajustes.
- En la distribución libre, las piezas perforadas idénticas quedan mejor alineadas y conservan las piezas pequeñas en sus huecos. Las piezas pequeñas restantes pueden agruparse en filas.
- Para los contornos formados por segmentos rectos, NestorCut comprueba la separación indicada a partir de las líneas de corte.
- El motor reconoce algunas distribuciones sin desperdicio y puede comparar varias distribuciones iniciales para lotes de barras largas.

## V0.9.38

*FR*

- Le navigateur réalise désormais l’import et le calcul, y compris pour la démo de 304 pièces. La démo ne consomme aucun crédit mensuel.
- Vos anciens projets restent consultables. Si tous les fichiers sont disponibles, déverrouillez le coffre si nécessaire et choisissez Copier sur cet appareil. Le nouveau projet reprend les pièces et les réglages de cet onglet. Vérifiez les quantités avant de relancer le calcul. Les résultats restent dans l’archive. Si un fichier manque, réimportez vos dessins d’origine.
- Pour un DWG, exportez d’abord un DXF dans votre logiciel de CAO. Un seul DWG bloque tout le lot. Remplacez chaque DWG signalé par son DXF et déposez à nouveau l’ensemble des fichiers.
- Avant de vous déconnecter, d’effacer les données du site ou de changer d’appareil, enregistrez le projet en .nestorcut et téléchargez séparément les résultats. Ouvrez le fichier depuis l’accueil pour créer un nouveau projet.

*EN*

- Your browser now imports and nests parts, including the 304-part demo. The demo leaves your monthly quota untouched.
- You can still view an earlier project. If all its files are available, unlock the vault if needed and select Copy to this device. This creates a separate project with the parts and settings from this tab. Check the quantities before running it. Results stay in the archive. If a file is missing, import your original drawings again.
- For a DWG, export a DXF from your CAD software before importing it. A DWG in a mixed drop blocks the entire batch. Replace each named DWG with its DXF and drop all files again.
- Before signing out, clearing site data or changing devices, save your project as a .nestorcut file and download the results separately. Open the saved file on the home page to create a new project.

*PT*

- O navegador faz a importação e o cálculo, inclusive na demonstração de 304 peças. A demonstração não usa sua cota mensal.
- Você ainda pode consultar os projetos antigos. Se todos os arquivos estiverem disponíveis, desbloqueie o cofre se necessário e escolha Copiar para este dispositivo. O novo projeto inclui as peças e as configurações desta aba. Confira as quantidades antes de calcular. Os resultados ficam no projeto antigo. Se faltar algum arquivo, importe os desenhos originais novamente.
- Para um DWG, primeiro exporte um DXF no seu programa CAD. Um único DWG bloqueia todo o lote. Substitua cada DWG indicado pelo DXF e arraste todos os arquivos novamente.
- Antes de sair da conta, limpar os dados do site ou mudar de dispositivo, salve o projeto em .nestorcut e baixe os resultados separadamente. Abra o arquivo na página inicial para criar um novo projeto.

*IT*

- Il browser esegue importazione e calcolo anche per la demo da 304 pezzi. La demo non consuma la quota mensile.
- Puoi ancora consultare i vecchi progetti. Se tutti i file sono disponibili, sblocca la cassaforte se necessario e scegli Copia su questo dispositivo. Il nuovo progetto riprende pezzi e impostazioni di questa scheda. Verifica le quantità prima del calcolo. I risultati restano nell’archivio. Se manca un file, importa di nuovo i disegni originali.
- Per un DWG, esporta prima un DXF dal software CAD. Un solo DWG blocca l’intero gruppo. Sostituisci ciascun DWG segnalato con il suo DXF e trascina di nuovo tutti i file.
- Prima di uscire dall’account, cancellare i dati del sito o cambiare dispositivo, salva il progetto in formato .nestorcut e scarica i risultati separatamente. Apri il file dalla pagina iniziale per creare un nuovo progetto.

*DE*

- Import und Berechnung laufen im Browser, auch für die Demo mit 304 Teilen. Die Demo belastet Ihr Monatskontingent nicht.
- Sie können ältere Projekte weiterhin einsehen. Sind alle Dateien vorhanden, entsperren Sie bei Bedarf den Tresor und wählen Sie Auf dieses Gerät kopieren. Das neue Projekt enthält die Teile und Einstellungen aus diesem Tab. Prüfen Sie vor dem Start die Stückzahlen. Die Ergebnisse bleiben im Archiv. Fehlt eine Datei, importieren Sie die Originalzeichnungen erneut.
- Exportieren Sie DWG-Dateien vor dem Import in Ihrem CAD-Programm als DXF. Eine einzige DWG blockiert den gesamten Import. Ersetzen Sie jede gemeldete DWG durch ihre DXF und ziehen Sie alle Dateien erneut ins Fenster.
- Speichern Sie das Projekt als .nestorcut-Datei und laden Sie die Ergebnisse separat herunter, bevor Sie sich abmelden, Websitedaten löschen oder das Gerät wechseln. Öffnen Sie die Datei auf der Startseite, um ein neues Projekt anzulegen.

*ES*

- El navegador realiza la importación y el cálculo, incluso en la demostración de 304 piezas. La demostración no consume tu cuota mensual.
- Puedes seguir consultando los proyectos anteriores. Si están disponibles todos los archivos, desbloquea la caja fuerte si hace falta y elige Copiar en este dispositivo. El nuevo proyecto recoge las piezas y los ajustes de esta pestaña. Comprueba las cantidades antes de calcular. Los resultados permanecen en el archivo. Si falta algún fichero, vuelve a importar los dibujos originales.
- Si tienes un DWG, expórtalo primero a DXF desde tu programa de CAD. Un solo DWG bloquea el lote entero. Sustituye cada DWG señalado por su DXF y vuelve a arrastrar todos los archivos.
- Antes de cerrar sesión, borrar los datos del sitio o cambiar de dispositivo, guarda el proyecto en un archivo .nestorcut y descarga los resultados por separado. Abre el archivo desde la página de inicio para crear un proyecto nuevo.

## V0.9.37

*FR*

- Lors de la finition de la dernière tôle, NestorCut pouvait confondre les trous de pièces différentes et abandonner le nouveau placement. Ce défaut a été corrigé pour les commandes sur plusieurs tôles, comme la démo « Tôlerie marine » de 304 pièces.
- Lorsque chaque pièce percée contient toutes les petites pièces prévues, NestorCut les garde dans leurs trous et répartit les ensembles complets plus régulièrement entre les rangées ou les colonnes de la grille.
- Sur une bande avec un jeu nul, NestorCut vérifie que les pièces peuvent se toucher sans se chevaucher ni dépasser des bords.
- Sur une bande où les orientations des pièces sont imposées, NestorCut compare plusieurs déplacements dans le navigateur avant d’en choisir un pour rapprocher les pièces.

*EN*

- When refining the layout on the last sheet, NestorCut could mix up holes belonging to different parts and discard the new layout. This is fixed for multi-sheet jobs such as the 304-part “Marine sheet metal” demo.
- When each part with cutouts holds its full set of smaller parts, NestorCut keeps those parts in their cutouts and distributes the complete sets more evenly across the rows or columns of the grid.
- With zero clearance on a strip, NestorCut checks that parts can touch without overlapping or extending past the edges.
- When part orientations are fixed on a strip, NestorCut compares several moves in the browser before choosing one to bring the parts closer together.

*PT*

- Ao ajustar a disposição na última chapa, o NestorCut podia confundir os furos de peças diferentes e descartar a nova disposição. Corrigimos esse problema em trabalhos com várias chapas, como a demonstração “Caldeiraria naval” de 304 peças.
- Quando cada peça furada contém todas as peças menores previstas, o NestorCut mantém essas peças nos furos e distribui os conjuntos completos de forma mais uniforme entre as linhas ou colunas da grade.
- Com folga zero na faixa, o NestorCut verifica se as peças podem se tocar sem se sobrepor nem ultrapassar as bordas.
- Quando as orientações das peças na faixa são fixas, o NestorCut compara vários deslocamentos no navegador antes de escolher um para aproximar as peças.

*IT*

- Nel rifinire la disposizione sull’ultima lamiera, NestorCut poteva confondere i fori di pezzi diversi e scartare la nuova disposizione. Il problema è stato corretto per i lavori su più lamiere, come la demo «Carpenteria navale» da 304 pezzi.
- Quando ogni pezzo forato contiene tutti i pezzi più piccoli previsti, NestorCut li mantiene nei rispettivi fori e distribuisce i gruppi completi in modo più uniforme tra le righe o le colonne della griglia.
- Con distanza zero tra i pezzi sul nastro, NestorCut verifica che possano toccarsi senza sovrapporsi né sporgere dai bordi.
- Se gli orientamenti dei pezzi sul nastro sono vincolati, NestorCut confronta più spostamenti nel browser prima di sceglierne uno per avvicinare i pezzi.

*DE*

- Beim Optimieren der letzten Blechtafel konnte NestorCut Ausschnitte verschiedener Teile verwechseln und die neue Anordnung verwerfen. Der Fehler bei Aufträgen mit mehreren Blechtafeln wie der Demo „Schiffbaublech“ mit 304 Teilen wurde behoben.
- Wenn jedes Teil mit Ausschnitten bereits alle vorgesehenen Kleinteile enthält, belässt NestorCut sie in ihren Ausschnitten und verteilt die vollständigen Gruppen gleichmäßiger auf die Reihen oder Spalten des Rasters.
- Bei einem Teileabstand von null auf dem Blechstreifen prüft NestorCut, ob sich die Teile berühren können, ohne sich zu überlappen oder über den Rand zu ragen.
- Sind die Ausrichtungen der Teile auf dem Blechstreifen fest vorgegeben, vergleicht NestorCut im Browser mehrere Verschiebungen und wählt eine aus, um die Teile näher zusammenzurücken.

*ES*

- Al ajustar la distribución en la última chapa, NestorCut podía confundir los agujeros de piezas distintas y descartar la nueva distribución. Hemos corregido este problema en trabajos de varias chapas, como la demo «Calderería naval» de 304 piezas.
- Cuando cada pieza perforada contiene todas las piezas pequeñas previstas, NestorCut las mantiene en sus agujeros y reparte los conjuntos completos de manera más uniforme entre las filas o columnas de la cuadrícula.
- Con separación cero en una banda, NestorCut comprueba que las piezas puedan tocarse sin solaparse ni rebasar los bordes.
- Cuando las orientaciones de las piezas en la banda son fijas, NestorCut compara varios desplazamientos en el navegador antes de elegir uno para acercar las piezas.

## V0.9.36

*FR*

- Pour deux formats de rectangles de même hauteur, NestorCut peut placer les petites pièces en bout de rangée et dans les rangées libres. Une commande de 30 pièces de 900 × 40 mm et de 300 pièces de 60 × 40 mm, auparavant refusée, tient sur deux tôles de 1 000 × 1 000 mm avec 1 mm de jeu entre les pièces et au bord.
- Pour une commande de rectangles tous identiques, si le premier placement est incomplet, NestorCut essaie de combiner les orientations autorisées sur les tôles déjà utilisées. Dans notre essai, les 90 pièces de 200 × 150 mm tiennent sur deux tôles avec 1 mm de jeu demandé.

*EN*

- For two sizes of rectangle with the same height, NestorCut can place smaller parts at the ends of rows and in empty rows. A previously rejected order of 30 parts measuring 900 × 40 mm and 300 measuring 60 × 40 mm fits on two 1,000 × 1,000 mm sheets with 1 mm clearance between parts and at the edges.
- For orders consisting entirely of identical rectangles, if the first layout is incomplete, NestorCut tries mixing allowed orientations on the sheets already in use. In our test, all 90 pieces measuring 200 × 150 mm fit on two sheets with a requested clearance of 1 mm.

*PT*

- Para dois tamanhos de retângulo com a mesma altura, o NestorCut pode colocar as peças menores no fim das fileiras e nas fileiras livres. Um pedido antes recusado, com 30 peças de 900 × 40 mm e 300 de 60 × 40 mm, cabe em duas chapas de 1 000 × 1 000 mm com 1 mm de folga entre as peças e nas bordas.
- Se um pedido só de retângulos idênticos ficar incompleto, o NestorCut tenta combinar as orientações permitidas nas chapas já usadas. No nosso teste, as 90 peças de 200 × 150 mm couberam em duas chapas com uma folga solicitada de 1 mm.

*IT*

- Per due formati di rettangoli della stessa altezza, NestorCut può disporre i pezzi più piccoli alla fine delle file e nelle file libere. Un ordine prima rifiutato, con 30 pezzi da 900 × 40 mm e 300 da 60 × 40 mm, entra in due lamiere da 1 000 × 1 000 mm con 1 mm di distanza tra i pezzi e dai bordi.
- Se un ordine di soli rettangoli identici rimane incompleto, NestorCut prova a combinare gli orientamenti consentiti sulle lamiere già in uso. Nel nostro test, tutti i 90 pezzi da 200 × 150 mm sono entrati su due lamiere con una distanza richiesta di 1 mm.

*DE*

- Bei zwei Rechteckformaten gleicher Höhe kann NestorCut die kleineren Teile am Reihenende und in freien Reihen anordnen. Ein zuvor abgelehnter Auftrag mit 30 Teilen von 900 × 40 mm und 300 Teilen von 60 × 40 mm passt auf zwei Bleche von 1 000 × 1 000 mm mit 1 mm Abstand zwischen den Teilen und zum Rand.
- Besteht ein Auftrag nur aus identischen Rechtecken und bleiben Teile übrig, versucht NestorCut, die zulässigen Ausrichtungen auf den bereits verwendeten Blechen zu kombinieren. Im Test passten alle 90 Teile mit den Maßen 200 × 150 mm bei einem vorgegebenen Abstand von 1 mm auf zwei Bleche.

*ES*

- Para dos tamaños de rectángulo de la misma altura, NestorCut puede colocar las piezas pequeñas al final de las filas y en las filas libres. Un pedido antes rechazado, con 30 piezas de 900 × 40 mm y 300 de 60 × 40 mm, cabe en dos chapas de 1 000 × 1 000 mm con 1 mm de separación entre piezas y respecto a los bordes.
- Si un pedido compuesto solo por rectángulos idénticos queda incompleto, NestorCut intenta combinar las orientaciones permitidas en las chapas que ya se están usando. En nuestra prueba, las 90 piezas de 200 × 150 mm cupieron en dos chapas con una separación solicitada de 1 mm.

## V0.9.35

*FR*

- Sur une tôle ronde sans défaut, le calcul sur votre appareil peut réorganiser des disques de trois diamètres en respectant les quantités et les priorités. Dans le cas testé, le placement passe de 24 à 29 disques sur la même tôle, avec 0,5 mm demandés entre pièces et 0 mm au bord.
- Le rapport vérifie séparément le jeu entre les disques et le jeu au bord de la tôle sur les contours de coupe du DXF.

*EN*

- On a round sheet without defects, nesting on your device can rearrange disks of three diameters while respecting quantities and priorities. The tested layout improved from 24 to 29 disks on the same sheet with clearances set to 0.5 mm between parts and 0 mm at the sheet edge.
- The report checks disk-to-disk clearance and sheet-edge clearance separately using the DXF cut contours.

*PT*

- Em uma chapa redonda sem defeitos, o cálculo no seu dispositivo pode reorganizar discos de três diâmetros respeitando as quantidades e prioridades. No caso testado, passaram a caber 29 discos na mesma chapa, antes eram 24, com folgas definidas de 0,5 mm entre peças e 0 mm na borda.
- O relatório verifica separadamente a folga entre os discos e a folga até a borda da chapa usando os contornos de corte do DXF.

*IT*

- Su una lamiera rotonda senza difetti, il calcolo sul dispositivo può ridisporre dischi di tre diametri rispettando quantità e priorità. Nel caso provato si passa da 24 a 29 dischi sulla stessa lamiera, con distanze impostate a 0,5 mm tra i pezzi e 0 mm dal bordo.
- Il rapporto verifica separatamente la distanza tra i dischi e quella dal bordo della lamiera usando i contorni di taglio del DXF.

*DE*

- Auf einem runden Blech ohne Fehlstellen kann die Berechnung auf Ihrem Gerät Scheiben mit drei Durchmessern neu anordnen und dabei Stückzahlen und Prioritäten berücksichtigen. Im getesteten Fall passen jetzt 29 Scheiben statt 24 auf dasselbe Blech. Eingestellt waren 0,5 mm Abstand zwischen den Teilen und 0 mm zum Blechrand.
- Der Bericht prüft den Abstand zwischen den Scheiben und den Abstand zum Blechrand getrennt anhand der DXF-Schnittkonturen.

*ES*

- En una chapa redonda sin defectos, el cálculo en tu dispositivo puede reorganizar discos de tres diámetros respetando las cantidades y las prioridades. En el caso probado caben 29 discos en la misma chapa frente a los 24 anteriores, con una separación configurada de 0,5 mm entre piezas y 0 mm en el borde.
- El informe comprueba por separado la separación entre los discos y la distancia al borde de la chapa a partir de los contornos de corte del DXF.

## V0.9.34

*FR*

- Sur une tôle ronde sans défaut, le calcul sur votre appareil essaie un placement supplémentaire pour les disques de trois diamètres. Il tient compte des quantités demandées et des priorités de remplissage. Sur la configuration testée, 27 disques tiennent sur une seule tôle.
- Pour ce placement, le rapport mesure le jeu entre les disques et jusqu’au bord de la tôle à partir des cercles de coupe du DXF et du contour vérifié de la tôle.

*EN*

- On a round sheet without defects, nesting on your device tries an additional layout for disks of three diameters. It respects the requested quantities and fill priorities. On the tested setup, 27 disks fit on one sheet.
- For this layout, the report measures clearance between disks and to the sheet edge using the DXF cut circles and the verified sheet outline.

*PT*

- Em uma chapa redonda sem defeitos, o cálculo no seu dispositivo testa uma disposição adicional para discos de três diâmetros. Ele respeita as quantidades solicitadas e as prioridades de preenchimento. Na configuração testada, couberam 27 discos em uma única chapa.
- Para essa disposição, o relatório mede a folga entre os discos e até a borda da chapa com base nos círculos de corte do DXF e no contorno verificado da chapa.

*IT*

- Su una lamiera rotonda senza difetti, il calcolo sul dispositivo prova una disposizione aggiuntiva per dischi di tre diametri. Rispetta le quantità richieste e le priorità di riempimento. Nella configurazione provata, su una sola lamiera trovano posto 27 dischi.
- Per questa disposizione, il rapporto misura la distanza tra i dischi e dal bordo della lamiera usando i cerchi di taglio del DXF e il contorno verificato della lamiera.

*DE*

- Bei einem runden Blech ohne Fehlstellen prüft die Berechnung auf Ihrem Gerät eine zusätzliche Anordnung für Scheiben mit drei Durchmessern. Sie berücksichtigt die gewünschten Stückzahlen und die Prioritäten beim Auffüllen. Im getesteten Fall passen 27 Scheiben auf ein Blech.
- Für diese Anordnung misst der Bericht die Abstände zwischen den Scheiben und zum Blechrand anhand der kreisförmigen Schnittkonturen in der DXF-Datei und der geprüften Blechkontur.

*ES*

- En una chapa redonda sin defectos, el cálculo en tu dispositivo prueba una distribución adicional para discos de tres diámetros. Respeta las cantidades solicitadas y las prioridades de llenado. En la configuración probada caben 27 discos en una sola chapa.
- Para esta distribución, el informe mide la separación entre los discos y hasta el borde de la chapa a partir de los círculos de corte del DXF y del contorno verificado de la chapa.

## V0.9.33

*FR*

- Pour Unlimited et Pro, le site et l’application affichent le prix annuel, le total de douze mensualités et le pourcentage économisé.

*EN*

- The website and app show the yearly price for Unlimited and Pro alongside the cost of twelve monthly payments and the percentage saved.

*PT*

- O site e o aplicativo mostram o preço anual dos planos Unlimited e Pro, o total de doze mensalidades e o percentual de economia.

*IT*

- Il sito e l’app mostrano il prezzo annuale di Unlimited e Pro, il totale di dodici mensilità e la percentuale di risparmio.

*DE*

- Website und App zeigen für Unlimited und Pro den Jahrespreis, die Summe von zwölf Monatszahlungen und die prozentuale Ersparnis.

*ES*

- La web y la aplicación muestran el precio anual de Unlimited y Pro, el total de doce mensualidades y el porcentaje de ahorro.

## V0.9.32

*FR*

- Quand plusieurs pièces identiques ont un trou, le moteur peut réutiliser le même placement de petites pièces dans chaque trou. Il vérifie l’espacement sur les contours de coupe du DXF et tient compte des quantités demandées.
- Une fois les quantités demandées placées, vous pouvez remplir la matière restante avec des exemplaires supplémentaires. Réglez la priorité sur les fiches cochées « Insérer le maximum de pièces ». La priorité 1 passe en premier.
- Le calcul sur serveur peut combiner vos chutes en stock avec des formats de tôle disponibles en quantité illimitée. Il privilégie le stock et le rapport indique les tôles neuves utilisées.
- Le rapport PDF compte chaque pièce à découper, y compris les petites pièces placées dans les trous. Avec Unlimited ou Pro, enregistrez le logo et les coordonnées de votre entreprise dans votre profil pour les retrouver sur vos rapports avancés.
- Unlimited et Pro sont disponibles à l’année pour 190 € et 390 € respectivement. Lors de la souscription, Stripe recueille l’adresse de facturation. Une entreprise peut indiquer sa raison sociale même sans numéro de TVA.

*EN*

- When identical parts have a hole, the nesting engine can reuse the same arrangement of smaller parts in each hole. It checks spacing against the DXF cutting contours and accounts for the quantities you requested.
- Once the requested quantities are placed, you can fill the remaining material with extra copies. Set the priority on part cards marked “Insert as many parts as fit”. Priority 1 goes first.
- Server nesting can combine offcuts in stock with sheet sizes available in unlimited quantities. It gives priority to stock, and the report shows which new sheets were used.
- The PDF report counts every part to be cut, including smaller parts nested in holes. With Unlimited or Pro, save your company logo and contact details in your profile for use on advanced reports.
- Unlimited and Pro are available for €190 and €390 per year respectively. Stripe collects the billing address at checkout. Businesses can enter their legal name even without a VAT number.

*PT*

- Quando várias peças iguais têm um furo, o motor pode repetir a mesma disposição de peças menores em cada furo. Ele verifica o espaçamento nos contornos de corte do DXF e considera as quantidades solicitadas.
- Depois de posicionar as quantidades solicitadas, você pode preencher o material restante com cópias extras. Defina a prioridade nas fichas com a opção “Inserir o máximo de peças” marcada. A prioridade 1 vem primeiro.
- O cálculo no servidor pode combinar sobras em estoque com formatos de chapa disponíveis em quantidade ilimitada. Ele dá preferência ao estoque, e o relatório mostra quais chapas novas foram usadas.
- O relatório PDF conta cada peça a cortar, inclusive as peças menores posicionadas nos furos. Com Unlimited ou Pro, salve o logotipo e os dados de contato da empresa no seu perfil para usar nos relatórios avançados.
- Os planos Unlimited e Pro estão disponíveis por 190 € e 390 € por ano, respectivamente. A Stripe solicita o endereço de cobrança na assinatura. A empresa pode informar a razão social mesmo sem um número de IVA.

*IT*

- Quando più pezzi identici hanno un foro, il motore può ripetere la stessa disposizione di pezzi più piccoli in ciascun foro. Verifica la distanza sui contorni di taglio del DXF e tiene conto delle quantità richieste.
- Una volta posizionate le quantità richieste, puoi riempire il materiale rimanente con copie aggiuntive. Imposta la priorità nelle schede con l’opzione «Inserisci il massimo di pezzi» attiva. La priorità 1 viene prima delle altre.
- Il calcolo sul server può combinare gli sfridi a magazzino con formati di lamiera disponibili in quantità illimitata. Dà la precedenza alle scorte e il rapporto indica quali lamiere nuove sono state utilizzate.
- Il rapporto PDF conta ogni pezzo da tagliare, compresi quelli più piccoli posizionati nei fori. Con Unlimited o Pro puoi salvare il logo e i recapiti aziendali nel profilo per usarli nei rapporti avanzati.
- Unlimited e Pro sono disponibili rispettivamente a 190 € e 390 € all’anno. Stripe richiede l’indirizzo di fatturazione al momento dell’abbonamento. Le aziende possono indicare la ragione sociale anche senza partita IVA.

*DE*

- Bei identischen Teilen mit einem Loch kann die Verschachtelung dieselbe Anordnung kleinerer Teile in jedem Loch wiederverwenden. Der Abstand wird anhand der DXF-Schneidkonturen geprüft. Die angeforderten Stückzahlen werden berücksichtigt.
- Sobald die angeforderten Stückzahlen platziert sind, können zusätzliche Exemplare die verbleibende Fläche füllen. Legen Sie die Priorität auf den Teilekarten mit der Option „Maximal viele Teile einfügen“ fest. Priorität 1 kommt zuerst.
- Die Berechnung auf dem Server kann vorhandene Restbleche mit Blechformaten in unbegrenzter Menge kombinieren. Der Bestand hat Vorrang. Der Bericht zeigt, welche neuen Bleche verwendet wurden.
- Der PDF-Bericht zählt jedes zu schneidende Teil, auch kleinere Teile in Löchern. Mit Unlimited oder Pro können Sie Ihr Firmenlogo und Ihre Kontaktdaten im Profil für erweiterte Berichte speichern.
- Unlimited und Pro sind im Jahresabo für 190 € bzw. 390 € erhältlich. Stripe erfasst beim Abschluss die Rechnungsadresse. Unternehmen können ihren Firmennamen auch ohne Umsatzsteuer-Identifikationsnummer angeben.

*ES*

- Cuando varias piezas idénticas tienen un agujero, el motor puede repetir la misma distribución de piezas pequeñas en cada agujero. Comprueba la separación en los contornos de corte del DXF y tiene en cuenta las cantidades solicitadas.
- Una vez colocadas las cantidades solicitadas, puedes aprovechar el material restante con copias adicionales. Define la prioridad en las fichas con la opción «Insertar el máximo de piezas» activada. La prioridad 1 va primero.
- El cálculo en el servidor puede combinar retales disponibles con formatos de chapa en cantidad ilimitada. Da prioridad a las existencias y el informe indica qué chapas nuevas se han utilizado.
- El informe PDF cuenta cada pieza que se va a cortar, incluidas las piezas pequeñas colocadas en los agujeros. Con Unlimited o Pro, guarda el logotipo y los datos de contacto de tu empresa en el perfil para usarlos en los informes avanzados.
- Unlimited y Pro están disponibles por 190 € y 390 € al año, respectivamente. Stripe solicita la dirección de facturación al suscribirse. Las empresas pueden indicar su razón social aunque no tengan número de IVA.

## V0.9.31

*FR*

- La page du projet regroupe le titre et le nombre de pièces et de fichiers. Le bouton d’enregistrement reste accessible sur les petits écrans.
- En fin de calcul, le résumé et le bouton d’ouverture du résultat sont réunis sous l’aperçu. Le rapport met davantage en évidence le taux d’utilisation de la matière.

*EN*

- The project page groups the title with the part and file counts. The save button stays accessible on small screens.
- When a calculation finishes, the summary and the button to open the result sit together below the preview. The report makes material utilization easier to read.

*PT*

- A página do projeto reúne o título e as contagens de peças e arquivos. O botão de salvar continua acessível em telas pequenas.
- Ao fim do cálculo, o resumo e o botão para abrir o resultado ficam juntos abaixo da prévia. O relatório destaca o aproveitamento do material.

*IT*

- La pagina del progetto raggruppa il titolo con il numero di pezzi e file. Il pulsante di salvataggio resta accessibile sugli schermi piccoli.
- Al termine del calcolo, il riepilogo e il pulsante per aprire il risultato sono riuniti sotto l’anteprima. Il rapporto mette in evidenza l’utilizzo del materiale.

*DE*

- Die Projektseite zeigt den Titel zusammen mit der Anzahl der Teile und Dateien. Die Schaltfläche zum Speichern bleibt auf kleinen Bildschirmen erreichbar.
- Nach der Berechnung stehen die Zusammenfassung und die Schaltfläche zum Öffnen des Ergebnisses gemeinsam unter der Vorschau. Die Materialausnutzung ist im Bericht leichter abzulesen.

*ES*

- La página del proyecto agrupa el título y el número de piezas y archivos. El botón de guardado sigue accesible en pantallas pequeñas.
- Al terminar el cálculo, el resumen y el botón para abrir el resultado quedan juntos debajo de la vista previa. El informe destaca el aprovechamiento del material.

## V0.9.30

*FR*

- Remplissage maximum avec « Imbriquer dans les trous » : une fiche cochée qui a un trou reçoit maintenant, avant le calcul, les pièces cochées qui tiennent dans ce trou (par exemple 4 petites pièces dans le trou d'une grande). Les pièces logées dans les trous ne prennent plus de place sur la tôle, donc il tient plus de lots : 165 au lieu de 144 sur notre essai. Avec « Proportion exacte », un trou ne reçoit jamais plus de pièces que le lot n'en demande.

*EN*

- Maximum fill with "Nest parts inside holes": a ticked card with a hole now receives, before the calculation, the ticked parts that fit in that hole (for example 4 small parts in the hole of a large one). Parts placed in holes no longer take room on the sheet, so more batches fit: 165 instead of 144 in our test. With "Exact ratio", a hole never receives more parts than the batch needs.

*PT*

- Preenchimento máximo com "Aninhar nos furos": uma ficha marcada que tem um furo agora recebe, antes do cálculo, as peças marcadas que cabem nesse furo (por exemplo 4 peças pequenas no furo de uma grande). As peças colocadas nos furos já não ocupam espaço na chapa, então cabem mais lotes: 165 em vez de 144 no nosso teste. Com "Proporção exata", um furo nunca recebe mais peças do que o lote pede.

*IT*

- Riempimento massimo con «Annida nei fori»: una scheda spuntata che ha un foro ora riceve, prima del calcolo, i pezzi spuntati che ci stanno in quel foro (per esempio 4 pezzi piccoli nel foro di uno grande). I pezzi messi nei fori non occupano più spazio sulla lamiera, quindi ci stanno più lotti: 165 invece di 144 nella nostra prova. Con «Proporzione esatta», un foro non riceve mai più pezzi di quanti ne chieda il lotto.

*DE*

- Maximale Füllung mit „In Löcher verschachteln“: Eine angekreuzte Karte mit einem Loch erhält jetzt vor der Berechnung die angekreuzten Teile, die in dieses Loch passen (zum Beispiel 4 kleine Teile im Loch eines großen). Teile in Löchern belegen keinen Platz mehr auf dem Blech, daher passen mehr Sätze: 165 statt 144 in unserem Test. Mit „Genaues Verhältnis“ erhält ein Loch nie mehr Teile, als der Satz verlangt.

*ES*

- Llenado máximo con «Anidar en los agujeros»: una ficha marcada que tiene un agujero ahora recibe, antes del cálculo, las piezas marcadas que caben en ese agujero (por ejemplo 4 piezas pequeñas en el agujero de una grande). Las piezas colocadas en los agujeros ya no ocupan sitio en la chapa, así que caben más lotes: 165 en lugar de 144 en nuestra prueba. Con «Proporción exacta», un agujero nunca recibe más piezas de las que pide el lote.

## V0.9.29

*FR*

- Sur les projets « Cet appareil », le placement et le rapport de contrôle tiennent compte du rayon exact des pièces circulaires du DXF. À 0 mm d’espacement, les pièces peuvent se toucher sans se chevaucher.

*EN*

- In “This device” projects, placement and the verification report account for the exact radius of circular DXF parts. At 0 mm spacing, parts can touch without overlapping.

*PT*

- Nos projetos “Este dispositivo”, o posicionamento e o relatório de verificação consideram o raio exato das peças circulares do DXF. Com espaçamento de 0 mm, as peças podem se tocar sem se sobrepor.

*IT*

- Nei progetti «Questo dispositivo», il posizionamento e il rapporto di verifica tengono conto del raggio esatto dei pezzi circolari del DXF. Con una distanza di 0 mm, i pezzi possono toccarsi senza sovrapporsi.

*DE*

- Bei Projekten „Dieses Gerät“ berücksichtigen die Platzierung und der Prüfbericht den exakten Radius kreisförmiger DXF-Teile. Bei 0 mm Abstand dürfen sich die Teile berühren, ohne sich zu überlappen.

*ES*

- En los proyectos «Este dispositivo», la colocación y el informe de verificación tienen en cuenta el radio exacto de las piezas circulares del DXF. Con una separación de 0 mm, las piezas pueden tocarse sin solaparse.

## V0.9.28

*FR*

- Remplissage maximum, sur les projets « Cet appareil » : cochez « Insérer le maximum de pièces » sur une ou plusieurs fiches et donnez à chacune une proportion (par exemple 1 A pour 2 B). Les tôles déclarées sont remplies avec autant de lots complets que possible, puis avec les pièces cochées qui rentrent encore ; cochez « Proportion exacte » pour s'arrêter aux lots complets. Les fiches non cochées gardent leur quantité et sont toujours toutes placées. Le calcul prend jusqu'à une minute. Pas avec une tôle à quantité illimitée.
- Résultat, rapport, texte copié, CSV et PDF : « 60 lots : 60 A, 120 B, + 11 B » et « Quantités fixes : 3 C, toutes placées ».

*EN*

- Maximum fill, on "This device" projects: tick "Insert as many parts as fit" on one or more cards and give each a ratio (for example 1 A for 2 B). The declared sheets are filled with as many complete batches as possible, then with the ticked parts that still fit; tick "Exact ratio" to stop at complete batches. Unticked cards keep their quantity and are always all placed. The calculation takes up to a minute. Not with an unlimited-quantity sheet.
- Result, report, copied text, CSV and PDF: "60 batches: 60 A, 120 B, + 11 B" and "Fixed quantities: 3 C, all placed".

*PT*

- Preenchimento máximo, nos projetos "Este dispositivo": marque "Inserir o máximo de peças" em uma ou mais fichas e dê a cada uma uma proporção (por exemplo 1 A para 2 B). As chapas declaradas são preenchidas com o máximo de lotes completos, depois com as peças marcadas que ainda cabem; marque "Proporção exata" para parar nos lotes completos. As fichas não marcadas mantêm a quantidade e são sempre todas colocadas. O cálculo leva até um minuto. Não com uma chapa de quantidade ilimitada.
- Resultado, relatório, texto copiado, CSV e PDF: "60 lotes: 60 A, 120 B, + 11 B" e "Quantidades fixas: 3 C, todas colocadas".

*IT*

- Riempimento massimo, nei progetti «Questo dispositivo»: spunta «Inserisci il massimo di pezzi» su una o più schede e dai a ciascuna una proporzione (per esempio 1 A per 2 B). Le lamiere dichiarate vengono riempite con il maggior numero possibile di lotti completi, poi con i pezzi spuntati che ci stanno ancora; spunta «Proporzione esatta» per fermarti ai lotti completi. Le schede non spuntate mantengono la loro quantità e sono sempre tutte posizionate. Il calcolo richiede fino a un minuto. Non con una lamiera in quantità illimitata.
- Risultato, rapporto, testo copiato, CSV e PDF: «60 lotti: 60 A, 120 B, + 11 B» e «Quantità fisse: 3 C, tutte collocate».

*DE*

- Maximale Füllung, bei Projekten „Dieses Gerät“: Kreuzen Sie bei einer oder mehreren Karten „Maximal viele Teile einfügen“ an und geben Sie jeder ein Verhältnis (zum Beispiel 1 A zu 2 B). Die angegebenen Bleche werden mit so vielen vollständigen Sätzen wie möglich gefüllt, dann mit den angekreuzten Teilen, die noch passen; kreuzen Sie „Genaues Verhältnis“ an, um bei vollständigen Sätzen aufzuhören. Nicht angekreuzte Karten behalten ihre Menge und werden immer vollständig platziert. Die Berechnung dauert bis zu einer Minute. Nicht mit einem Blech in unbegrenzter Menge.
- Ergebnis, Bericht, kopierter Text, CSV und PDF: „60 Sätze: 60 A, 120 B, + 11 B“ und „Feste Mengen: 3 C, alle platziert“.

*ES*

- Llenado máximo, en los proyectos «Este dispositivo»: marque «Insertar el máximo de piezas» en una o varias fichas y dé a cada una una proporción (por ejemplo 1 A por 2 B). Las chapas declaradas se llenan con el máximo de lotes completos y luego con las piezas marcadas que aún caben; marque «Proporción exacta» para detenerse en los lotes completos. Las fichas sin marcar conservan su cantidad y siempre se colocan todas. El cálculo tarda hasta un minuto. No con una chapa de cantidad ilimitada.
- Resultado, informe, texto copiado, CSV y PDF: «60 lotes: 60 A, 120 B, + 11 B» y «Cantidades fijas: 3 C, todas colocadas».

## V0.9.27

*FR*

- Rapport d'imbrication, texte copié et PDF : avec une tôle à quantité illimitée, le bloc garde son titre « Matière nécessaire » (il disait « Tôles »). Les lignes « Du stock » et « À prévoir » ne changent pas.

*EN*

- Nesting report, copied text and PDF: with an unlimited-quantity sheet, the block keeps its "Material needed" title (it used to say "Sheets"). The "From stock" and "To plan" lines are unchanged.

*PT*

- Relatório de nesting, texto copiado e PDF: com uma chapa de quantidade ilimitada, o bloco mantém o título "Material necessário" (antes dizia "Chapas"). As linhas "Do estoque" e "A prever" não mudam.

*IT*

- Rapporto di nesting, testo copiato e PDF: con una lamiera in quantità illimitata, il blocco mantiene il titolo «Materiale necessario» (prima diceva «Lamiere»). Le righe «Dallo stock» e «Da pianificare» non cambiano.

*DE*

- Nesting-Bericht, kopierter Text und PDF: Mit einem Blech in unbegrenzter Menge behält der Block seinen Titel „Benötigtes Material“ (bisher stand dort „Bleche“). Die Zeilen „Aus dem Bestand“ und „Einzuplanen“ bleiben unverändert.

*ES*

- Informe de nesting, texto copiado y PDF: con una chapa de cantidad ilimitada, el bloque conserva su título «Material necesario» (antes decía «Chapas»). Las líneas «Del stock» y «Por planificar» no cambian.

## V0.9.26

*FR*

- Quantité de tôles illimitée, sur les projets « Cet appareil » : cochez « Quantité illimitée » sous une tôle. Vos tôles à quantité fixe, stock et chutes, sont remplies d'abord et numérotées en premier ; les tôles illimitées complètent, autant qu'il en faut (1 000 tôles au plus par calcul). Quand une tôle neuve est de toute façon nécessaire, il peut arriver qu'une tôle du stock reste inutilisée.
- Rapport d'imbrication, texte copié, CSV et PDF : « Du stock » et « À prévoir » sont séparés, avec l'origine de chaque tôle.
- Import « Cet appareil » : un trait ou un arc qui s'arrête au milieu d'un autre trait (une bosse ronde posée sur le côté d'un rectangle, par exemple) n'était pas raccordé dans environ un cas sur quatre : la forme restait hors de la pièce ou un trou manquait, et l'import signalait des tracés ouverts. Il est maintenant raccordé, pour les pièces comme pour les tôles importées.
- Import « Cet appareil » : un trait tracé d'un trou jusqu'au bord de la pièce (une fente, un trait de scie) ne fait plus disparaître le trou.
- La fenêtre Support, la page d'erreur et les infobulles des boutons à icône parlent maintenant votre langue, dans les six langues.
- Allemand, espagnol, italien et portugais relus de bout en bout : portugais du Brésil partout, tutoiement en espagnol et en italien, mêmes mots d'un écran à l'autre. En français, l'application dit « imbrication » et « e-mail » partout. La page Benchmarks et les anciennes nouveautés existent aussi dans les six langues.
- Sur téléphone, la fenêtre de résultat montre la tôle d'abord et le rapport s'ouvre en haut. Les noms de projets ne sont plus coupés dans la colonne Projets.
- Au clavier, le focus se voit partout et les volets fermés ne retiennent plus la tabulation. Les colonnes Projets et Résultats vides disent quoi faire, et « m² » ne passe plus seul à la ligne.

*EN*

- Unlimited sheet quantity, in "This device" projects: tick "Unlimited quantity" under a sheet. Your fixed-quantity sheets, stock and offcuts, are filled and numbered first; unlimited sheets complete the job, as many as needed (1,000 sheets at most per calculation). When a new sheet is needed anyway, a stock sheet can occasionally stay unused.
- Nesting report, copied text, CSV and PDF: "From stock" and "To plan" are shown separately, with the source of each sheet.
- "This device" import: a line or arc that ends in the middle of another line (a round bump on the side of a rectangle, for example) was not joined in about one case in four: the shape stayed outside the part or a hole was missing, and the import reported open paths. It is now joined, for parts as for imported sheets.
- "This device" import: a line drawn from a hole to the edge of the part (a slot, a saw cut) no longer makes the hole disappear.
- The Support window, the error page and the tooltips of icon buttons now speak your language, in all six languages.
- German, Spanish, Italian and Portuguese reviewed end to end: Brazilian Portuguese throughout, informal address in Spanish and Italian, the same words from one screen to the next. The Benchmarks page and the older release notes are also available in all six languages.
- On phones, the result window shows the sheet first and the report opens at the top. Project names are no longer cut off in the Projects column.
- With the keyboard, focus is visible everywhere and closed side panels no longer trap the Tab key. Empty Projects and Results columns say what to do, and "m²" no longer wraps onto a line of its own.

*PT*

- Quantidade ilimitada de chapas, nos projetos "Este dispositivo": marque "Quantidade ilimitada" abaixo de uma chapa. As chapas com quantidade fixa, estoque e retalhos, são preenchidas e numeradas primeiro; as chapas ilimitadas completam o trabalho, quantas forem necessárias (no máximo 1.000 chapas por cálculo). Quando uma chapa nova é necessária de qualquer forma, uma chapa do estoque pode ocasionalmente ficar sem uso.
- Relatório de nesting, texto copiado, CSV e PDF: "Do estoque" e "A prever" aparecem separados, com a origem de cada chapa.
- Importação "Este dispositivo": uma linha ou um arco que termina no meio de outra linha (uma saliência redonda no lado de um retângulo, por exemplo) não era ligado em cerca de um caso em quatro: a forma ficava fora da peça ou faltava um furo, e a importação indicava trajetos abertos. Agora ele é ligado, tanto nas peças quanto nas chapas importadas.
- Importação "Este dispositivo": uma linha traçada de um furo até a borda da peça (uma fenda, um corte de serra) não faz mais o furo desaparecer.
- A janela de Suporte, a página de erro e as dicas dos botões com ícone agora falam o seu idioma, nos seis idiomas.
- Alemão, espanhol, italiano e português revisados de ponta a ponta: português do Brasil em todo lugar, tratamento informal em espanhol e italiano, as mesmas palavras de uma tela para outra. A página Benchmarks e as novidades antigas também estão nos seis idiomas.
- No celular, a janela de resultado mostra a chapa primeiro e o relatório abre no topo. Os nomes de projeto não são mais cortados na coluna Projetos.
- Pelo teclado, o foco fica visível em todo lugar e os painéis fechados não prendem mais a tecla Tab. As colunas Projetos e Resultados vazias dizem o que fazer, e "m²" não passa mais sozinho para a linha seguinte.

*IT*

- Quantità illimitata di lamiere, nei progetti «Questo dispositivo»: spunta «Quantità illimitata» sotto una lamiera. Le lamiere in quantità fissa, stock e ritagli, vengono riempite e numerate per prime; le lamiere illimitate completano il lavoro, quante ne servono (al massimo 1.000 lamiere per calcolo). Quando una lamiera nuova è comunque necessaria, può capitare che una lamiera dello stock resti inutilizzata.
- Rapporto di nesting, testo copiato, CSV e PDF: «Dallo stock» e «Da pianificare» sono separati, con l'origine di ogni lamiera.
- Importazione «Questo dispositivo»: una linea o un arco che finisce a metà di un'altra linea (una gobba tonda sul lato di un rettangolo, per esempio) non veniva collegato in circa un caso su quattro: la forma restava fuori dal pezzo o mancava un foro, e l'importazione segnalava tracciati aperti. Ora viene collegato, sia per i pezzi sia per le lamiere importate.
- Importazione «Questo dispositivo»: una linea tracciata da un foro fino al bordo del pezzo (una fessura, un taglio di sega) non fa più sparire il foro.
- La finestra di Supporto, la pagina di errore e i suggerimenti dei pulsanti con icona ora parlano la tua lingua, in tutte e sei le lingue.
- Tedesco, spagnolo, italiano e portoghese riletti da cima a fondo: portoghese del Brasile ovunque, il «tu» in spagnolo e in italiano, le stesse parole da una schermata all'altra. Anche la pagina Benchmark e le novità precedenti sono nelle sei lingue.
- Sul telefono, la finestra del risultato mostra prima la lamiera e il rapporto si apre dall'alto. I nomi dei progetti non sono più tagliati nella colonna Progetti.
- Da tastiera, il focus è visibile ovunque e i pannelli chiusi non trattengono più il tasto Tab. Le colonne Progetti e Risultati vuote dicono cosa fare, e «m²» non va più a capo da solo.

*DE*

- Unbegrenzte Blechmenge, in Projekten „Dieses Gerät“: Haken Sie unter einem Blech „Unbegrenzte Menge“ an. Ihre Bleche mit fester Menge, Bestand und Restbleche, werden zuerst belegt und zuerst nummeriert; die unbegrenzten Bleche ergänzen den Auftrag, so viele wie nötig (höchstens 1.000 Bleche pro Berechnung). Wenn ohnehin ein neues Blech nötig ist, kann gelegentlich ein Blech aus dem Bestand ungenutzt bleiben.
- Nesting-Bericht, kopierter Text, CSV und PDF: „Aus dem Bestand“ und „Einzuplanen“ stehen getrennt, mit der Herkunft jedes Blechs.
- Import „Dieses Gerät“: Eine Linie oder ein Bogen, die in der Mitte einer anderen Linie enden (zum Beispiel ein runder Buckel an der Seite eines Rechtecks), wurden in etwa einem von vier Fällen nicht verbunden: Die Form blieb außerhalb des Teils oder ein Loch fehlte, und der Import meldete offene Konturen. Sie werden jetzt verbunden, für Teile wie für importierte Bleche.
- Import „Dieses Gerät“: Eine Linie von einem Loch bis zum Rand des Teils (ein Schlitz, ein Sägeschnitt) lässt das Loch nicht mehr verschwinden.
- Das Support-Fenster, die Fehlerseite und die Tooltips der Symbolschaltflächen sprechen jetzt Ihre Sprache, in allen sechs Sprachen.
- Deutsch, Spanisch, Italienisch und Portugiesisch vollständig überarbeitet: durchgehend brasilianisches Portugiesisch, Duzen im Spanischen und Italienischen, dieselben Begriffe auf allen Bildschirmen. Die Benchmark-Seite und die älteren Neuigkeiten gibt es ebenfalls in allen sechs Sprachen.
- Auf dem Smartphone zeigt das Ergebnisfenster zuerst das Blech, und der Bericht öffnet sich oben. Projektnamen werden in der Spalte „Projekte“ nicht mehr abgeschnitten.
- Mit der Tastatur ist der Fokus überall sichtbar, und geschlossene Seitenleisten halten die Tabulatortaste nicht mehr fest. Leere Spalten „Projekte“ und „Ergebnisse“ sagen, was zu tun ist, und „m²“ rutscht nicht mehr allein in die nächste Zeile.

*ES*

- Cantidad ilimitada de chapas, en los proyectos «Este dispositivo»: marca «Cantidad ilimitada» debajo de una chapa. Tus chapas de cantidad fija, stock y sobrantes, se llenan y se numeran primero; las chapas ilimitadas completan el trabajo, tantas como hagan falta (1.000 chapas como máximo por cálculo). Cuando de todos modos hace falta una chapa nueva, a veces una chapa del stock puede quedar sin usar.
- Informe de nesting, texto copiado, CSV y PDF: «Del stock» y «Por planificar» aparecen por separado, con el origen de cada chapa.
- Importación «Este dispositivo»: una línea o un arco que termina en medio de otra línea (una protuberancia redonda en el lado de un rectángulo, por ejemplo) no se unía en aproximadamente un caso de cada cuatro: la forma quedaba fuera de la pieza o faltaba un agujero, y la importación señalaba trazados abiertos. Ahora se une, tanto en las piezas como en las chapas importadas.
- Importación «Este dispositivo»: una línea trazada desde un agujero hasta el borde de la pieza (una ranura, un corte de sierra) ya no hace desaparecer el agujero.
- La ventana de Soporte, la página de error y las ayudas de los botones con icono ya hablan tu idioma, en los seis idiomas.
- Alemán, español, italiano y portugués revisados de principio a fin: portugués de Brasil en todas partes, tuteo en español e italiano, las mismas palabras de una pantalla a otra. La página Benchmarks y las novedades antiguas también están en los seis idiomas.
- En el móvil, la ventana del resultado muestra primero la chapa y el informe se abre arriba. Los nombres de proyecto ya no se cortan en la columna Proyectos.
- Con el teclado, el foco se ve en todas partes y los paneles cerrados ya no retienen la tecla Tab. Las columnas Proyectos y Resultados vacías dicen qué hacer, y «m²» ya no salta solo a la línea siguiente.

## V0.9.25

*FR*

- « Enregistrer le projet » garde un projet « Cet appareil » dans un fichier `.nestorcut` : pièces, quantités, réglages, tôles importées et leurs zones. « Ouvrir un projet enregistré », sur l'accueil, le rouvre en nouveau projet, sans rien envoyer ; un clic sur Nest refait le calcul. Le fichier ne contient ni résultat ni fichier de coupe. Un fichier abîmé ou modifié est refusé.
- Nouveau bouton « Rapport PDF » dans le rapport de nesting, pour toutes les offres : un rapport à imprimer avec le logo NestorCut, une page de résumé (matière à prévoir, pièces posées, densité, surfaces, chute, contrôles) et une page par tôle avec son plan.
- « Rapport avancé » pour Unlimited et Pro : votre logo et le nom de votre entreprise, des champs libres (client, référence, matière, commentaire), la longueur de coupe et le nombre d'amorçages. Pour un calcul « Cet appareil », un numéro sur chaque pièce du plan, la liste des pièces de chaque tôle et une page des pièces. Le PDF se fabrique dans votre navigateur ; votre logo est gardé dans ce navigateur et n'est jamais envoyé à nos serveurs.
- Distance au bord de la tôle sur les projets « Nos serveurs » : le réglage marche maintenant aussi sur ces projets, avec les mêmes règles et les mêmes fichiers de coupe que sur un projet « Cet appareil ». Avec une distance au bord, le calcul se fait sur votre appareil, même avec un abonnement, et le résultat reste dans ce navigateur. Pas disponible avec un fichier DWG, ni dans la démo.
- Import sur nos serveurs : un contour fait de lignes et d'arcs dont les extrémités ne se touchaient pas tout à fait pouvait rester ouvert. Il est refermé, comme sur un projet « Cet appareil ».
- Coffre chiffré : renouveler la clé ou retirer le coffre pendant qu'un autre onglet envoie des fichiers, ou pendant un calcul, ne rend plus ces fichiers illisibles. L'envoi attend la fin de l'opération ; pendant un calcul, le renouvellement ou le retrait est refusé avec un message clair, à refaire une fois le calcul fini.
- La touche Échap ne ferme plus que la fenêtre du dessus.

*EN*

- "Save project" keeps a "This device" project in a `.nestorcut` file: parts, quantities, settings, imported sheets and their zones. "Open a saved project", on the home page, reopens it as a new project without sending anything; one click on Nest runs the calculation again. The file holds no result and no cutting file. A damaged or modified file is refused.
- New "PDF report" button in the nesting report, on every plan: a printable report with the NestorCut logo, a summary page (material to plan, placed parts, density, areas, offcut, checks) and one page per sheet with its layout.
- "Advanced report" on Unlimited and Pro: your logo and company name, free fields (customer, reference, material, comment), cutting length and pierce count. For a "This device" nesting, a number on every part of the layout, the part list of each sheet and a parts page. The PDF is built in your browser; your logo is kept in this browser and never sent to our servers.
- Distance to the sheet edge in "Our servers" projects: the setting now works in these projects too, with the same rules and the same cut files as in a "This device" project. With an edge distance, the calculation runs on your device, even with a subscription, and the result stays in this browser. Not available with a DWG file, nor in the demo.
- Import on our servers: an outline made of lines and arcs whose ends did not quite meet could stay open. It is now closed, as in a "This device" project.
- Encrypted vault: renewing your key or turning the vault off while another tab is uploading files, or while a job is running, no longer leaves those files unreadable. The upload waits for the operation to finish; during a job, the renewal or removal is refused with a clear message — try again once the job is done.
- The Esc key now closes only the window on top.

*PT*

- "Salvar o projeto" guarda um projeto "Este dispositivo" num arquivo `.nestorcut`: peças, quantidades, configurações, chapas importadas e suas zonas. "Abrir um projeto salvo", na página inicial, o reabre como um novo projeto, sem enviar nada; um clique em Nest refaz o cálculo. O arquivo não contém resultado nem arquivo de corte. Um arquivo danificado ou modificado é recusado.
- Novo botão "Relatório PDF" no relatório de nesting, em todos os planos: um relatório para imprimir com o logotipo NestorCut, uma página de resumo (material a prever, peças posicionadas, densidade, áreas, retalho, verificações) e uma página por chapa com o seu desenho.
- "Relatório avançado" no Unlimited e no Pro: seu logotipo e o nome da sua empresa, campos livres (cliente, referência, material, comentário), o comprimento de corte e o número de pontos de perfuração. Para um cálculo "Este dispositivo", um número em cada peça do desenho, a lista de peças de cada chapa e uma página de peças. O PDF é gerado no seu navegador; seu logotipo fica guardado neste navegador e nunca é enviado aos nossos servidores.
- Distância à borda da chapa nos projetos "Nossos servidores": o ajuste agora também funciona nesses projetos, com as mesmas regras e os mesmos arquivos de corte que num projeto "Este dispositivo". Com uma distância à borda, o cálculo é feito no seu dispositivo, mesmo com uma assinatura, e o resultado fica neste navegador. Não disponível com um arquivo DWG, nem na demo.
- Importação nos nossos servidores: um contorno feito de linhas e arcos cujas pontas não se tocavam exatamente podia ficar aberto. Agora é fechado, como num projeto "Este dispositivo".
- Cofre criptografado: trocar a chave ou desativar o cofre enquanto outra aba envia arquivos, ou durante um cálculo, não deixa mais esses arquivos ilegíveis. O envio aguarda o fim da operação; durante um cálculo, a troca ou a desativação é recusada com uma mensagem clara — tente novamente quando o cálculo terminar.
- A tecla Esc fecha apenas a janela da frente.

*IT*

- "Salva il progetto" conserva un progetto "Questo dispositivo" in un file `.nestorcut`: pezzi, quantità, impostazioni, lamiere importate e le loro zone. "Apri un progetto salvato", nella pagina iniziale, lo riapre come nuovo progetto, senza inviare nulla; un clic su Nest rifà il calcolo. Il file non contiene né risultati né file di taglio. Un file danneggiato o modificato viene rifiutato.
- Nuovo pulsante "Report PDF" nel report di nesting, per tutti i piani: un report da stampare con il logo NestorCut, una pagina di riepilogo (materiale da pianificare, pezzi posizionati, densità, superfici, ritaglio, controlli) e una pagina per lamiera con il suo disegno.
- "Report avanzato" per Unlimited e Pro: il tuo logo e il nome della tua azienda, campi liberi (cliente, riferimento, materiale, commento), la lunghezza di taglio e il numero di punti di sfondamento. Per un calcolo "Questo dispositivo", un numero su ogni pezzo del disegno, l'elenco dei pezzi di ogni lamiera e una pagina dei pezzi. Il PDF viene creato nel tuo browser; il tuo logo resta in questo browser e non viene mai inviato ai nostri server.
- Distanza dal bordo della lamiera nei progetti "I nostri server": l'impostazione ora funziona anche in questi progetti, con le stesse regole e gli stessi file di taglio di un progetto "Questo dispositivo". Con una distanza dal bordo, il calcolo avviene sul tuo dispositivo, anche con un abbonamento, e il risultato resta in questo browser. Non disponibile con un file DWG, né nella demo.
- Importazione sui nostri server: un contorno fatto di linee e archi le cui estremità non si toccavano del tutto poteva restare aperto. Ora viene chiuso, come in un progetto "Questo dispositivo".
- Cassaforte cifrata: rinnovare la chiave o disattivare la cassaforte mentre un'altra scheda carica file, o durante un calcolo, non rende più illeggibili quei file. Il caricamento attende la fine dell'operazione; durante un calcolo, il rinnovo o la disattivazione viene rifiutato con un messaggio chiaro: riprova quando il calcolo è finito.
- Il tasto Esc chiude solo la finestra in primo piano.

*DE*

- "Projekt speichern" bewahrt ein Projekt "Dieses Gerät" in einer `.nestorcut`-Datei auf: Teile, Mengen, Einstellungen, importierte Bleche und ihre Zonen. "Gespeichertes Projekt öffnen" auf der Startseite öffnet es als neues Projekt, ohne etwas zu senden; ein Klick auf Nest berechnet neu. Die Datei enthält weder Ergebnisse noch Schneiddateien. Eine beschädigte oder veränderte Datei wird abgelehnt.
- Neue Schaltfläche "PDF-Bericht" im Nesting-Bericht, für alle Tarife: ein druckbarer Bericht mit dem NestorCut-Logo, einer Übersichtsseite (zu planendes Material, platzierte Teile, Dichte, Flächen, Restblech, Prüfungen) und einer Seite pro Blech mit seinem Plan.
- "Erweiterter Bericht" für Unlimited und Pro: Ihr Logo und Firmenname, freie Felder (Kunde, Referenz, Material, Kommentar), Schnittlänge und Anzahl der Einstichpunkte. Bei einer Berechnung "Dieses Gerät" eine Nummer an jedem Teil im Plan, die Teileliste jedes Blechs und eine Teileseite. Das PDF wird in Ihrem Browser erstellt; Ihr Logo bleibt in diesem Browser und wird nie an unsere Server gesendet.
- Randabstand in Projekten "Unsere Server": Die Einstellung funktioniert jetzt auch in diesen Projekten, mit denselben Regeln und denselben Schnittdateien wie in einem Projekt "Dieses Gerät". Mit einem Randabstand wird auf Ihrem Gerät gerechnet, auch mit einem Abonnement, und das Ergebnis bleibt in diesem Browser. Nicht verfügbar mit einer DWG-Datei und nicht in der Demo.
- Import auf unseren Servern: Eine Kontur aus Linien und Bögen, deren Enden sich nicht ganz berührten, konnte offen bleiben. Sie wird jetzt geschlossen, wie in einem Projekt "Dieses Gerät".
- Verschlüsselter Tresor: Den Schlüssel zu erneuern oder den Tresor zu deaktivieren, während ein anderer Tab Dateien hochlädt oder eine Berechnung läuft, macht diese Dateien nicht mehr unlesbar. Der Upload wartet, bis der Vorgang beendet ist; während einer Berechnung wird das Erneuern oder Deaktivieren mit einer klaren Meldung abgelehnt – versuchen Sie es nach der Berechnung erneut.
- Die Esc-Taste schließt nur noch das oberste Fenster.

*ES*

- "Guardar el proyecto" conserva un proyecto "Este dispositivo" en un archivo `.nestorcut`: piezas, cantidades, ajustes, chapas importadas y sus zonas. "Abrir un proyecto guardado", en la página de inicio, lo vuelve a abrir como un nuevo proyecto, sin enviar nada; un clic en Nest rehace el cálculo. El archivo no contiene resultados ni archivos de corte. Un archivo dañado o modificado se rechaza.
- Nuevo botón "Informe PDF" en el informe de nesting, en todos los planes: un informe para imprimir con el logo de NestorCut, una página de resumen (material que planificar, piezas colocadas, densidad, superficies, sobrante, controles) y una página por chapa con su plano.
- "Informe avanzado" en Unlimited y Pro: tu logo y el nombre de tu empresa, campos libres (cliente, referencia, material, comentario), la longitud de corte y el número de puntos de perforación. Para un cálculo "Este dispositivo", un número en cada pieza del plano, la lista de piezas de cada chapa y una página de piezas. El PDF se genera en tu navegador; tu logo se guarda en este navegador y nunca se envía a nuestros servidores.
- Distancia al borde de la chapa en los proyectos "Nuestros servidores": el ajuste ahora también funciona en estos proyectos, con las mismas reglas y los mismos archivos de corte que en un proyecto "Este dispositivo". Con una distancia al borde, el cálculo se hace en tu dispositivo, incluso con una suscripción, y el resultado se queda en este navegador. No disponible con un archivo DWG, ni en la demo.
- Importación en nuestros servidores: un contorno hecho de líneas y arcos cuyos extremos no se tocaban del todo podía quedar abierto. Ahora se cierra, como en un proyecto "Este dispositivo".
- Caja fuerte cifrada: renovar la clave o desactivar la caja fuerte mientras otra pestaña sube archivos, o durante un cálculo, ya no deja esos archivos ilegibles. La subida espera a que termine la operación; durante un cálculo, la renovación o la desactivación se rechaza con un mensaje claro: vuelve a intentarlo cuando termine el cálculo.
- La tecla Esc ya solo cierra la ventana de arriba.

## V0.9.24

*FR*

- Un calcul « Cet appareil » laissé dans un onglet en arrière-plan se termine sans attendre votre retour sur l'onglet.
- Sur un écran de 1 200 à 1 320 px de large, le bouton Support ne cache plus le message sous le bouton Nest.

*EN*

- A "This device" nesting left in a background tab now finishes without waiting for you to come back to the tab.
- On screens 1,200 to 1,320 px wide, the Support button no longer hides the message under the Nest button.

*PT*

- Um cálculo "Este dispositivo" deixado numa aba em segundo plano termina sem esperar que você volte à aba.
- Em telas de 1 200 a 1 320 px de largura, o botão Suporte não esconde mais a mensagem abaixo do botão Nest.

*IT*

- Un calcolo "Questo dispositivo" lasciato in una scheda in secondo piano termina senza aspettare che torni sulla scheda.
- Sugli schermi larghi da 1 200 a 1 320 px, il pulsante Supporto non nasconde più il messaggio sotto il pulsante Nest.

*DE*

- Eine Berechnung "Dieses Gerät" in einem Tab im Hintergrund wird fertig, ohne dass Sie zum Tab zurückkehren müssen.
- Auf Bildschirmen mit 1 200 bis 1 320 px Breite verdeckt die Schaltfläche Support nicht mehr die Meldung unter der Schaltfläche Nest.

*ES*

- Un cálculo "Este dispositivo" dejado en una pestaña en segundo plano termina sin esperar a que vuelvas a la pestaña.
- En pantallas de 1 200 a 1 320 px de ancho, el botón Soporte ya no tapa el mensaje bajo el botón Nest.

## V0.9.23

*FR*

- Imbrication dans les trous : quand « Imbriquer dans les trous » est coché, l'option « Grille » n'est plus proposée si elle laisse hors des trous des pièces qui y tiennent. Les options proposées mettent les petites pièces dans les trous.

*EN*

- Nesting inside holes: when "Nest parts inside holes" is checked, the "Grid" option is no longer offered if it leaves outside the holes parts that fit in them. The options offered put the small parts in the holes.

*PT*

- Aninhamento nos furos: com "Aninhar nos furos" marcado, a opção "Grade" não é mais proposta se deixar fora dos furos peças que cabem neles. As opções propostas colocam as peças pequenas nos furos.

*IT*

- Annidamento nei fori: con "Annida nei fori" attivo, l'opzione "Griglia" non viene più proposta se lascia fuori dai fori pezzi che vi entrano. Le opzioni proposte mettono i pezzi piccoli nei fori.

*DE*

- Verschachtelung in Löchern: Ist "In Löcher verschachteln" aktiviert, wird die Option "Raster" nicht mehr angeboten, wenn sie Teile außerhalb der Löcher lässt, die hineinpassen. Die angebotenen Optionen legen die kleinen Teile in die Löcher.

*ES*

- Anidado en los agujeros: con "Anidar en los agujeros" activado, la opción "Rejilla" ya no se propone si deja fuera de los agujeros piezas que caben en ellos. Las opciones propuestas ponen las piezas pequeñas en los agujeros.

## V0.9.22

*FR*

- Distance au bord réglable, séparée de l'espacement entre pièces (projets « Cet appareil ») : laissez le champ vide pour garder l'espacement, mettez une valeur positive pour éloigner les pièces du bord, ou négative pour qu'elles puissent en dépasser (au plus la moitié de la plus petite pièce). Elle vaut pour les tôles rectangulaires comme pour les tôles importées ; les zones interdites gardent l'espacement. Les fichiers de coupe gardent le vrai contour de la tôle et le même zéro.
- Fichier SheetCam .job : sur un calcul de plusieurs tôles, le .job d'une option pouvait reprendre les positions d'une autre option. Chaque option a maintenant le sien.

*EN*

- Adjustable distance to the sheet edge, separate from the spacing between parts ("This device" projects): leave the field empty to keep the spacing, enter a positive value to keep parts further from the edge, or a negative one to let them hang off it (at most half of the smallest part). It works for rectangular and imported sheets; forbidden zones keep the spacing. Cut files keep the real sheet outline and the same zero.
- SheetCam .job file: in a nesting over several sheets, the .job of one option could carry the positions of another option. Each option now has its own.

*PT*

- Distância à borda ajustável, separada do espaçamento entre peças (projetos "Este dispositivo"): deixe o campo vazio para manter o espaçamento, use um valor positivo para afastar as peças da borda, ou negativo para que possam ultrapassá-la (no máximo metade da menor peça). Vale para chapas retangulares e importadas; as zonas proibidas mantêm o espaçamento. Os arquivos de corte mantêm o contorno real da chapa e o mesmo zero.
- Arquivo SheetCam .job: num cálculo com várias chapas, o .job de uma opção podia trazer as posições de outra opção. Cada opção agora tem o seu.

*IT*

- Distanza dal bordo regolabile, separata dalla distanza tra i pezzi (progetti "Questo dispositivo"): lascia il campo vuoto per mantenere la distanza tra i pezzi, inserisci un valore positivo per allontanare i pezzi dal bordo, o negativo per lasciarli sporgere (al massimo metà del pezzo più piccolo). Vale per le lamiere rettangolari e importate; le zone vietate mantengono la distanza tra i pezzi. I file di taglio mantengono il contorno reale della lamiera e lo stesso zero.
- File SheetCam .job: in un calcolo su più lamiere, il .job di un'opzione poteva riprendere le posizioni di un'altra opzione. Ora ogni opzione ha il suo.

*DE*

- Einstellbarer Randabstand, getrennt vom Abstand zwischen den Teilen (Projekte "Dieses Gerät"): Feld leer lassen, um den Teileabstand zu behalten, einen positiven Wert eingeben, um die Teile weiter vom Rand fernzuhalten, oder einen negativen, damit sie überstehen dürfen (höchstens die Hälfte des kleinsten Teils). Gilt für rechteckige und importierte Bleche; Sperrzonen behalten den Teileabstand. Die Schnittdateien behalten die echte Blechkontur und denselben Nullpunkt.
- SheetCam-.job-Datei: Bei einer Berechnung über mehrere Bleche konnte die .job-Datei einer Option die Positionen einer anderen Option enthalten. Jede Option hat jetzt ihre eigene.

*ES*

- Distancia al borde ajustable, separada de la separación entre piezas (proyectos "Este dispositivo"): deja el campo vacío para mantener la separación, pon un valor positivo para alejar las piezas del borde, o negativo para que puedan sobresalir (como máximo la mitad de la pieza más pequeña). Vale para chapas rectangulares e importadas; las zonas prohibidas mantienen la separación. Los archivos de corte mantienen el contorno real de la chapa y el mismo cero.
- Archivo SheetCam .job: en un cálculo con varias chapas, el .job de una opción podía llevar las posiciones de otra opción. Ahora cada opción tiene el suyo.

## V0.9.21

*FR*

- Import : des cercles, des trous ronds et des contours arrondis (lignes et arcs) pouvaient disparaître quand leurs cotes tombaient sur certaines valeurs, surtout dans les dessins en pouces (1 à 15 % des contours arrondis selon la précision du dessin). C'est corrigé, pour les pièces comme pour les tôles importées et leurs zones.
- Rapport : le contrôle des recouvrements mesure la vraie surface commune. Une pièce en C autour d'une pièce à trous n'est plus refusée à tort, et deux pièces posées l'une sur l'autre ne passent plus en vert.
- Fichier de coupe : un trou rond dessiné comme un arc d'un tour entier ne peut plus devenir un point dans le logiciel de coupe.
- Coffre chiffré : un envoi de fichiers en cours n'est plus abîmé par une déconnexion ou un déverrouillage dans un autre onglet, et la déconnexion referme le coffre.
- Tôle importée : un calcul presque plein n'est plus refusé d'avance ; le moteur décide.
- Le bouton Nest n'est plus grisé à tort quand chaque pièce tient dans au moins une des tôles.
- Démo : elle ne remplace plus les réglages de votre projet, et calcule avec 2 mm d'espacement comme annoncé.
- Pouces : un fichier SheetCam .job déposé garde le bon kerf et la bonne sécurité, et la page s'affiche directement dans votre unité.

*EN*

- Import: circles, round holes and rounded outlines (lines and arcs) could disappear when their coordinates fell on certain values, mostly in drawings in inches (1 to 15 % of rounded outlines depending on the precision of the drawing). This is fixed, for parts as for imported sheets and their zones.
- Report: the overlap check now measures the real common area. A C-shaped part around a part with holes is no longer refused by mistake, and two parts placed on top of each other no longer pass as green.
- Cut file: a round hole drawn as a full-turn arc can no longer become a point in the cutting software.
- Encrypted vault: an upload in progress is no longer damaged by a logout or an unlock in another tab, and logging out locks the vault.
- Imported sheet: a nest that is almost full is no longer refused in advance; the engine decides.
- The Nest button is no longer greyed out by mistake when every part fits at least one of the sheets.
- Demo: it no longer replaces the settings of your project, and it nests with a 2 mm spacing as announced.
- Inches: a dropped SheetCam .job keeps the right kerf and safety, and the page shows your unit right away.

*PT*

- Importação: círculos, furos redondos e contornos arredondados (linhas e arcos) podiam desaparecer quando suas cotas caíam em certos valores, sobretudo em desenhos em polegadas (1 a 15 % dos contornos arredondados conforme a precisão do desenho). Corrigido, para as peças e para as chapas importadas e suas zonas.
- Relatório: a verificação de sobreposição mede a área comum real. Uma peça em C em volta de uma peça com furos não é mais recusada por engano, e duas peças uma sobre a outra não passam mais como verdes.
- Arquivo de corte: um furo redondo desenhado como um arco de volta inteira não pode mais virar um ponto no software de corte.
- Cofre criptografado: um envio em andamento não é mais danificado por um logout ou um desbloqueio em outra aba, e o logout tranca o cofre.
- Chapa importada: um cálculo quase cheio não é mais recusado antecipadamente; o motor decide.
- O botão Nest não fica mais desativado por engano quando cada peça cabe em pelo menos uma das chapas.
- Demo: não substitui mais as configurações do seu projeto, e calcula com 2 mm de espaçamento como anunciado.
- Polegadas: um arquivo SheetCam .job mantém o kerf e a margem corretos, e a página aparece logo na sua unidade.

*IT*

- Importazione: cerchi, fori tondi e contorni arrotondati (linee e archi) potevano sparire quando le loro quote cadevano su certi valori, soprattutto nei disegni in pollici (dall'1 al 15 % dei contorni arrotondati secondo la precisione del disegno). Corretto, per i pezzi come per le lamiere importate e le loro zone.
- Rapporto: il controllo delle sovrapposizioni misura l'area comune reale. Un pezzo a C attorno a un pezzo con fori non viene più rifiutato per errore, e due pezzi uno sopra l'altro non passano più in verde.
- File di taglio: un foro tondo disegnato come arco di un giro intero non può più diventare un punto nel software di taglio.
- Cassaforte cifrata: un invio in corso non viene più rovinato da un logout o da uno sblocco in un'altra scheda, e il logout chiude la cassaforte.
- Lamiera importata: un calcolo quasi pieno non viene più rifiutato in anticipo; decide il motore.
- Il pulsante Nest non è più disattivato per errore quando ogni pezzo entra in almeno una delle lamiere.
- Demo: non sostituisce più le impostazioni del tuo progetto, e calcola con 2 mm di distanza come annunciato.
- Pollici: un file SheetCam .job mantiene il kerf e il margine corretti, e la pagina appare subito nella tua unità.

*DE*

- Import: Kreise, runde Löcher und gerundete Konturen (Linien und Bögen) konnten verschwinden, wenn ihre Maße auf bestimmte Werte fielen, vor allem in Zeichnungen in Zoll (1 bis 15 % der gerundeten Konturen je nach Genauigkeit der Zeichnung). Behoben, für Teile wie für importierte Bleche und ihre Zonen.
- Bericht: Die Überlappungsprüfung misst die echte gemeinsame Fläche. Ein C-förmiges Teil um ein Teil mit Löchern wird nicht mehr fälschlich abgelehnt, und zwei übereinanderliegende Teile werden nicht mehr grün.
- Schnittdatei: Ein rundes Loch, als Bogen über eine volle Umdrehung gezeichnet, kann in der Schneidsoftware nicht mehr zu einem Punkt werden.
- Verschlüsselter Tresor: Ein laufender Upload wird durch ein Abmelden oder ein Entsperren in einem anderen Tab nicht mehr beschädigt, und das Abmelden schließt den Tresor.
- Importiertes Blech: Eine fast volle Berechnung wird nicht mehr im Voraus abgelehnt; die Engine entscheidet.
- Die Schaltfläche Nest ist nicht mehr fälschlich gesperrt, wenn jedes Teil in mindestens eines der Bleche passt.
- Demo: Sie ersetzt die Einstellungen Ihres Projekts nicht mehr und rechnet wie angekündigt mit 2 mm Abstand.
- Zoll: Eine abgelegte SheetCam-.job-Datei behält den richtigen Kerf und Sicherheitsabstand, und die Seite erscheint sofort in Ihrer Einheit.

*ES*

- Importación: círculos, agujeros redondos y contornos redondeados (líneas y arcos) podían desaparecer cuando sus cotas caían en ciertos valores, sobre todo en dibujos en pulgadas (del 1 al 15 % de los contornos redondeados según la precisión del dibujo). Corregido, para las piezas y para las chapas importadas y sus zonas.
- Informe: el control de solapamientos mide el área común real. Una pieza en C alrededor de una pieza con agujeros ya no se rechaza por error, y dos piezas una encima de otra ya no pasan en verde.
- Archivo de corte: un agujero redondo dibujado como un arco de una vuelta entera ya no puede convertirse en un punto en el software de corte.
- Caja fuerte cifrada: un envío en curso ya no se estropea por un cierre de sesión o un desbloqueo en otra pestaña, y cerrar la sesión cierra la caja fuerte.
- Chapa importada: un cálculo casi lleno ya no se rechaza de antemano; decide el motor.
- El botón Nest ya no se desactiva por error cuando cada pieza cabe en al menos una de las chapas.
- Demo: ya no sustituye los ajustes de tu proyecto, y calcula con 2 mm de separación como se anuncia.
- Pulgadas: un archivo SheetCam .job conserva el kerf y la seguridad correctos, y la página aparece directamente en tu unidad.

## V0.9.20

*FR*

- Tôle importée en creux (équerre, peigne, chute à encoche) : certaines formes étaient refusées, vues presque vides, ou laissaient des pièces trop près du bord (le rapport le signalait). C'est corrigé. Les fichiers livrés portent toujours le contour exact.
- Tôle importée, avant le calcul : le nombre de tôles annoncé tient compte de la surface utile ; une pièce qui n'entre pas dans la forme est refusée avec son nom, au lieu de conseiller d'ajouter une tôle ; importer une tôle remplace la tôle par défaut si vous n'y avez pas touché et si le projet n'a pas de résultat.
- Calcul sur cet appareil : quand toutes les pièces n'ont pas trouvé leur place au bout de quelques secondes, la vue montre la meilleure disposition et le nombre de pièces posées, au lieu d'un message d'attente.
- Plus de 10 types de tôle dans un calcul : un message le dit. Avant, les suivants étaient ignorés sans le dire.
- Compte en pouces : un nouveau projet s'ouvre avec une tôle de 48 × 96 pouces et l'espacement converti. Avant, il affichait 1000 × 2000 pouces et 2 pouces d'espacement.
- Offres : la page et la fenêtre d'abonnement disent ce que Free et Unlimited permettent pour les tôles importées et pour le rapport de nesting.
- Messages plus justes : calcul « Cet appareil » en échec, dessin de tôle en espace papier, tôle introuvable dans ce navigateur. Un long nom de tôle n'est plus coupé.

*EN*

- Imported sheet with hollows (L shape, comb, notched offcut): some shapes were refused, seen as almost empty, or left parts too close to the edge (the report flagged it). This is fixed. The delivered files always carry the exact outline.
- Imported sheet, before the nest: the announced number of sheets now counts the usable area; a part that does not fit the shape is refused by name, instead of advising to add a sheet; importing a sheet replaces the default sheet if you have not changed it and the project has no result yet.
- Nesting on this device: when all the parts have not found their place after a few seconds, the view shows the best layout so far and the number of parts placed, instead of a waiting message.
- More than 10 sheet types in one nest: a message says so. Before, the extra ones were ignored without a word.
- Account in inches: a new project opens with a 48 × 96 inch sheet and the spacing converted. Before, it showed 1000 × 2000 inches and a 2 inch spacing.
- Plans: the page and the subscription window say what Free and Unlimited allow for imported sheets and for the nesting report.
- Clearer messages: failed "This device" nest, sheet drawing in paper space, sheet not found in this browser. A long sheet name is no longer cut.

*PT*

- Chapa importada com reentrâncias (em L, pente, retalho com entalhe): algumas formas eram recusadas, vistas como quase vazias, ou deixavam peças perto demais da borda (o relatório avisava). Corrigido. Os arquivos entregues têm sempre o contorno exato.
- Chapa importada, antes do cálculo: o número de chapas anunciado considera a área útil; uma peça que não cabe na forma é recusada pelo nome, em vez de aconselhar a adicionar uma chapa; importar uma chapa substitui a chapa padrão se você não a alterou e se o projeto ainda não tem resultado.
- Cálculo neste dispositivo: quando nem todas as peças encontraram lugar depois de alguns segundos, a vista mostra a melhor disposição e o número de peças colocadas, em vez de uma mensagem de espera.
- Mais de 10 tipos de chapa em um cálculo: uma mensagem avisa. Antes, os seguintes eram ignorados sem aviso.
- Conta em polegadas: um novo projeto abre com uma chapa de 48 × 96 polegadas e o espaçamento convertido. Antes, mostrava 1000 × 2000 polegadas e 2 polegadas de espaçamento.
- Planos: a página e a janela de assinatura dizem o que Free e Unlimited permitem para as chapas importadas e para o relatório de nesting.
- Mensagens mais claras: cálculo «Este dispositivo» com falha, desenho de chapa no espaço do papel, chapa não encontrada neste navegador. Um nome longo de chapa já não é cortado.

*IT*

- Lamiera importata con rientranze (a L, a pettine, ritaglio con intaglio): alcune forme erano rifiutate, viste quasi vuote, o lasciavano pezzi troppo vicini al bordo (il rapporto lo segnalava). Corretto. I file consegnati portano sempre il contorno esatto.
- Lamiera importata, prima del calcolo: il numero di lamiere annunciato tiene conto dell'area utile; un pezzo che non entra nella forma è rifiutato con il suo nome, invece di consigliare di aggiungere una lamiera; importare una lamiera sostituisce quella predefinita se non l'hai modificata e se il progetto non ha ancora risultati.
- Calcolo su questo dispositivo: quando dopo qualche secondo non tutti i pezzi hanno trovato posto, la vista mostra la disposizione migliore e il numero di pezzi collocati, invece di un messaggio di attesa.
- Più di 10 tipi di lamiera in un calcolo: un messaggio lo dice. Prima, quelli in più erano ignorati senza avviso.
- Account in pollici: un nuovo progetto si apre con una lamiera di 48 × 96 pollici e la distanza convertita. Prima mostrava 1000 × 2000 pollici e 2 pollici di distanza.
- Piani: la pagina e la finestra di abbonamento dicono cosa permettono Free e Unlimited per le lamiere importate e per il rapporto di nesting.
- Messaggi più chiari: calcolo «Questo dispositivo» non riuscito, disegno di lamiera nello spazio carta, lamiera non trovata in questo browser. Un nome di lamiera lungo non viene più tagliato.

*DE*

- Importiertes Blech mit Einbuchtungen (L-Form, Kamm, Rest mit Kerbe): einige Formen wurden abgelehnt, als fast leer gesehen oder ließen Teile zu nah am Rand (der Bericht meldete es). Behoben. Die gelieferten Dateien tragen immer die genaue Kontur.
- Importiertes Blech, vor der Berechnung: die angekündigte Anzahl Bleche zählt die nutzbare Fläche; ein Teil, das nicht in die Form passt, wird mit Namen abgelehnt, statt ein weiteres Blech zu empfehlen; der Import eines Blechs ersetzt das Standardblech, wenn Sie es nicht geändert haben und das Projekt noch kein Ergebnis hat.
- Berechnung auf diesem Gerät: haben nach einigen Sekunden nicht alle Teile ihren Platz gefunden, zeigt die Ansicht die bisher beste Anordnung und die Zahl der platzierten Teile statt einer Wartemeldung.
- Mehr als 10 Blechtypen in einer Berechnung: eine Meldung sagt es. Vorher wurden die weiteren ohne Hinweis ignoriert.
- Konto in Zoll: ein neues Projekt öffnet mit einem Blech von 48 × 96 Zoll und umgerechnetem Abstand. Vorher zeigte es 1000 × 2000 Zoll und 2 Zoll Abstand.
- Angebote: die Seite und das Abo-Fenster sagen, was Free und Unlimited bei importierten Blechen und beim Nesting-Bericht erlauben.
- Klarere Meldungen: fehlgeschlagene Berechnung „Dieses Gerät“, Blechzeichnung im Papierbereich, Blech in diesem Browser nicht gefunden. Ein langer Blechname wird nicht mehr abgeschnitten.

*ES*

- Chapa importada con entrantes (en L, peine, sobrante con muesca): algunas formas se rechazaban, se veían casi vacías o dejaban piezas demasiado cerca del borde (el informe lo avisaba). Corregido. Los archivos entregados llevan siempre el contorno exacto.
- Chapa importada, antes del cálculo: el número de chapas anunciado cuenta el área útil; una pieza que no cabe en la forma se rechaza con su nombre, en vez de aconsejar añadir una chapa; importar una chapa sustituye la chapa por defecto si no la has cambiado y si el proyecto aún no tiene resultado.
- Cálculo en este dispositivo: cuando a los pocos segundos no todas las piezas han encontrado su sitio, la vista muestra la mejor disposición y el número de piezas colocadas, en vez de un mensaje de espera.
- Más de 10 tipos de chapa en un cálculo: un mensaje lo dice. Antes, los siguientes se ignoraban sin avisar.
- Cuenta en pulgadas: un proyecto nuevo se abre con una chapa de 48 × 96 pulgadas y la separación convertida. Antes mostraba 1000 × 2000 pulgadas y 2 pulgadas de separación.
- Planes: la página y la ventana de suscripción dicen qué permiten Free y Unlimited para las chapas importadas y para el informe de nesting.
- Mensajes más claros: cálculo «Este dispositivo» fallido, dibujo de chapa en espacio papel, chapa no encontrada en este navegador. Un nombre de chapa largo ya no se corta.

## V0.9.19

*FR*

- Nouveau : positions des pièces en CSV. Dans un projet « Cet appareil », le bouton « Positions des pièces (CSV) » donne une ligne par pièce posée : la tôle, le fichier, le centre X et Y, le diamètre si la pièce est ronde, et sa rotation. Les valeurs sont mesurées sur le dessin livré. Le calcul est à relancer pour un résultat déjà fait.
- Nouveau : zéro des fichiers au choix, pour les résultats calculés dans votre navigateur : coin bas-gauche, comme avant, ou centre de la tôle. Il vaut pour le DXF, l'archive et les positions ; le nom du fichier le dit, et le repère X/Y de l'aperçu suit. Pour un disque importé, le zéro est le centre du cercle. Un fichier `.job` SheetCam garde le coin.
- Nouveau : défauts dessinés à la main sur une tôle importée. Dans la fenêtre de la tôle, trois outils (contour libre, cercle, rectangle) marquent une fracture ou un éclat, à la souris ou au doigt. Aucune pièce n'est posée sur un défaut, ni plus près que l'espacement. Un éclat qui touche le bord retire ce morceau du contour ; si les défauts coupent la tôle, le plus grand morceau est gardé et l'écran dit ce qui est perdu. Le zéro du fichier ne bouge pas.

*EN*

- New: part positions as CSV. In a "This device" project, the "Part positions (CSV)" button gives one line per placed part: the sheet, the file, the center X and Y, the diameter if the part is round, and its rotation. The values are measured on the delivered drawing. Run the nest again for a result made earlier.
- New: choose the zero of the files, for results computed in your browser: bottom-left corner, as before, or center of the sheet. It applies to the DXF, the archive and the positions; the file name says it, and the X/Y marker of the preview follows. For an imported disc, the zero is the center of the circle. A SheetCam `.job` file keeps the corner.
- New: draw defects by hand on an imported sheet. In the sheet window, three tools (free outline, circle, rectangle) mark a crack or a chip, with the mouse or a finger. No part is placed on a defect, nor closer to it than the spacing. A chip that touches the edge removes that piece of the outline; if the defects cut the sheet, the largest piece is kept and the screen says what is lost. The zero of the file does not move.

*PT*

- Novo: posições das peças em CSV. Em um projeto «Este dispositivo», o botão «Posições das peças (CSV)» dá uma linha por peça posicionada: a chapa, o arquivo, o centro X e Y, o diâmetro se a peça for redonda, e a sua rotação. Os valores são medidos no desenho entregue. Para um resultado já feito, execute o cálculo de novo.
- Novo: zero dos arquivos à escolha, para os resultados calculados no seu navegador: canto inferior esquerdo, como antes, ou centro da chapa. Vale para o DXF, o arquivo compactado e as posições; o nome do arquivo o indica, e a marca X/Y da visualização acompanha. Para um disco importado, o zero é o centro do círculo. Um arquivo `.job` do SheetCam mantém o canto.
- Novo: defeitos desenhados à mão em uma chapa importada. Na janela da chapa, três ferramentas (contorno livre, círculo, retângulo) marcam uma fissura ou uma lasca, com o mouse ou o dedo. Nenhuma peça é colocada sobre um defeito, nem mais perto do que o espaçamento. Uma lasca que toca a borda retira esse pedaço do contorno; se os defeitos cortam a chapa, o maior pedaço é mantido e a tela diz o que se perde. O zero do arquivo não muda.

*IT*

- Novità: posizioni dei pezzi in CSV. In un progetto «Questo dispositivo», il pulsante «Posizioni dei pezzi (CSV)» dà una riga per pezzo collocato: la lamiera, il file, il centro X e Y, il diametro se il pezzo è tondo, e la sua rotazione. I valori sono misurati sul disegno consegnato. Per un risultato già fatto, rilancia il calcolo.
- Novità: zero dei file a scelta, per i risultati calcolati nel tuo browser: angolo in basso a sinistra, come prima, o centro della lamiera. Vale per il DXF, l'archivio e le posizioni; il nome del file lo dice, e il riferimento X/Y dell'anteprima segue. Per un disco importato, lo zero è il centro del cerchio. Un file `.job` di SheetCam mantiene l'angolo.
- Novità: difetti disegnati a mano su una lamiera importata. Nella finestra della lamiera, tre strumenti (contorno libero, cerchio, rettangolo) segnano una crepa o una scheggiatura, con il mouse o con il dito. Nessun pezzo viene messo su un difetto, né più vicino della distanza impostata. Una scheggiatura che tocca il bordo toglie quel pezzo del contorno; se i difetti tagliano la lamiera, si tiene il pezzo più grande e lo schermo dice quanto si perde. Lo zero del file non si sposta.

*DE*

- Neu: Teilepositionen als CSV. In einem Projekt „Dieses Gerät“ gibt die Schaltfläche „Teilepositionen (CSV)“ eine Zeile je platziertem Teil: das Blech, die Datei, die Mitte X und Y, den Durchmesser bei einem runden Teil und seine Drehung. Die Werte sind an der gelieferten Zeichnung gemessen. Für ein älteres Ergebnis die Berechnung neu starten.
- Neu: Nullpunkt der Dateien wählbar, für im Browser berechnete Ergebnisse: Ecke unten links, wie bisher, oder Mitte des Blechs. Er gilt für das DXF, das Archiv und die Positionen; der Dateiname sagt es, und die X/Y-Markierung der Vorschau folgt. Bei einer importierten Scheibe ist der Nullpunkt die Mitte des Kreises. Eine `.job`-Datei von SheetCam behält die Ecke.
- Neu: Defekte von Hand auf ein importiertes Blech zeichnen. Im Blechfenster markieren drei Werkzeuge (freie Kontur, Kreis, Rechteck) einen Riss oder einen Ausbruch, mit der Maus oder dem Finger. Kein Teil wird auf einen Defekt gelegt, auch nicht näher als der Abstand. Ein Ausbruch am Rand entfernt dieses Stück der Kontur; teilen die Defekte das Blech, bleibt das größte Stück, und der Bildschirm sagt, was verloren geht. Der Nullpunkt der Datei bleibt, wo er ist.

*ES*

- Novedad: posiciones de las piezas en CSV. En un proyecto «Este dispositivo», el botón «Posiciones de piezas (CSV)» da una línea por pieza colocada: la chapa, el archivo, el centro X e Y, el diámetro si la pieza es redonda, y su rotación. Los valores se miden en el dibujo entregado. Para un resultado ya hecho, vuelve a lanzar el cálculo.
- Novedad: cero de los archivos a elegir, para los resultados calculados en tu navegador: esquina inferior izquierda, como antes, o centro de la chapa. Vale para el DXF, el archivo comprimido y las posiciones; el nombre del archivo lo indica, y la marca X/Y de la vista previa lo sigue. Para un disco importado, el cero es el centro del círculo. Un archivo `.job` de SheetCam conserva la esquina.
- Novedad: defectos dibujados a mano en una chapa importada. En la ventana de la chapa, tres herramientas (contorno libre, círculo, rectángulo) marcan una grieta o una desportilladura, con el ratón o con el dedo. Ninguna pieza se coloca sobre un defecto, ni más cerca que la separación. Una desportilladura que toca el borde quita ese trozo del contorno; si los defectos cortan la chapa, se conserva el trozo más grande y la pantalla dice lo que se pierde. El cero del archivo no se mueve.

## V0.9.18

*FR*

- Offre Unlimited accordée, ou payée dans un autre onglet, pendant que la page est ouverte : la page s'en rend compte quand vous y revenez, ou quand vous cliquez sur un téléchargement verrouillé. Avant, il fallait la recharger.
- Petite tôle : le repère X/Y dessiné dans un coin suit la taille de la tôle. Sur une tôle de moins de 700 mm, il pouvait couvrir des pièces.
- Projets « Cet appareil » : l'écran dit maintenant que les pièces et les résultats, gardés dans votre navigateur seulement, peuvent être perdus une fois le navigateur fermé, et sont effacés si vous vous déconnectez. Téléchargez ce que vous voulez garder.

*EN*

- Unlimited plan granted, or paid in another tab, while the page is open: the page notices when you come back to it, or when you click a locked download. Before, you had to reload it.
- Small sheet: the X/Y marker drawn in a corner now follows the size of the sheet. On a sheet under 700 mm, it could cover parts.
- "This device" projects: the screen now says that parts and results, kept in your browser only, may be lost once the browser is closed, and are erased if you log out. Download what you want to keep.

*PT*

- Plano Unlimited concedido, ou pago em outra aba, enquanto a página está aberta: a página percebe quando você volta a ela, ou quando você clica em um download bloqueado. Antes, era preciso recarregá-la.
- Chapa pequena: a marca X/Y desenhada em um canto agora acompanha o tamanho da chapa. Em uma chapa com menos de 700 mm, ela podia cobrir peças.
- Projetos «Este dispositivo»: a tela agora diz que as peças e os resultados, guardados apenas no seu navegador, podem ser perdidos depois que o navegador é fechado, e são apagados se você sair da conta. Baixe o que quiser guardar.

*IT*

- Piano Unlimited concesso, o pagato in un'altra scheda, mentre la pagina è aperta: la pagina se ne accorge quando ci torni, o quando clicchi su un download bloccato. Prima bisognava ricaricarla.
- Lamiera piccola: il riferimento X/Y disegnato in un angolo ora segue la dimensione della lamiera. Su una lamiera sotto i 700 mm, poteva coprire dei pezzi.
- Progetti «Questo dispositivo»: lo schermo dice ora che i pezzi e i risultati, conservati solo nel tuo browser, possono andare persi una volta chiuso il browser, e si cancellano se esci dal tuo account. Scarica ciò che vuoi conservare.

*DE*

- Unlimited-Plan gewährt oder in einem anderen Tab bezahlt, während die Seite geöffnet ist: Die Seite bemerkt es, wenn Sie zu ihr zurückkehren oder wenn Sie auf einen gesperrten Download klicken. Früher musste man sie neu laden.
- Kleines Blech: Die in einer Ecke gezeichnete X/Y-Markierung folgt jetzt der Größe des Blechs. Auf einem Blech unter 700 mm konnte sie Teile überdecken.
- Projekte „Dieses Gerät“: Der Bildschirm sagt jetzt, dass Teile und Ergebnisse, die nur in Ihrem Browser liegen, nach dem Schließen des Browsers verloren gehen können und beim Abmelden gelöscht werden. Laden Sie herunter, was Sie behalten möchten.

*ES*

- Plan Unlimited concedido, o pagado en otra pestaña, mientras la página está abierta: la página lo detecta cuando vuelves a ella, o cuando pulsas una descarga bloqueada. Antes, había que recargarla.
- Chapa pequeña: la marca X/Y dibujada en una esquina ahora sigue el tamaño de la chapa. En una chapa de menos de 700 mm, podía tapar piezas.
- Proyectos «Este dispositivo»: la pantalla dice ahora que las piezas y los resultados, guardados solo en tu navegador, pueden perderse al cerrar el navegador, y se borran si cierras sesión. Descarga lo que quieras conservar.

## V0.9.17

*FR*

- Nouveau : tôle importée d'un DXF. Dans un projet « Cet appareil », le bouton « Importer une tôle (DXF) » lit le contour d'une tôle de forme quelconque : disque, chute, plaque à encoches. L'imbrication reste à l'intérieur du vrai contour. Cercles, arcs, ellipses, courbes et polylignes à arcs sont lus.
- Zones interdites : dans la fenêtre d'import, chaque contour intérieur du dessin se clique pour devenir une zone interdite (trou déjà découpé, défaut, emplacement d'une bride). Aucune pièce n'y est posée. Rien n'est interdit tant que vous ne l'avez pas choisi, et les zones se modifient ensuite depuis la ligne de la tôle.
- Reprendre une chute : le fichier de coupe d'une tôle importée s'importe à son tour comme tôle. Les pièces déjà découpées y apparaissent comme contours intérieurs et s'interdisent en un clic ; le calcul suivant ne pose rien dessus.
- Résultat d'une tôle importée : l'aperçu, la vignette de la liste des résultats et la vue pendant le calcul dessinent le vrai contour, avec les zones interdites en rouge. La densité est mesurée sur la surface réelle de la tôle. Un contrôle « Zones interdites libres » s'ajoute aux contrôles existants, et la chute rectangulaire n'est plus annoncée pour ces tôles.
- Fichier de coupe d'une tôle importée : le vrai contour est sur le calque BIN_BOUNDARY et les zones interdites sur le calque FORBIDDEN_ZONE, à exclure de la découpe dans votre logiciel de pilotage. Le zéro reste le coin bas-gauche du rectangle qui entoure la tôle. Le cadre autour des pièces (calque OUT_SHAPE) n'est pas tracé sur ces tôles.
- La forme de la tôle reste dans votre navigateur, comme vos pièces : elle n'est pas envoyée.
- Offre Free : vous importez la tôle, marquez les zones, imbriquez, et voyez l'aperçu, les contrôles et la densité. Les fichiers de coupe de ces calculs (DXF, ZIP, .job SheetCam) et la vue DXF demandent l'offre Unlimited ; reprendre une chute passe par le fichier de coupe téléchargé, donc par Unlimited.
- Calcul avec deux formats de tôle : pendant le calcul, les pièces de la plus grande tôle ne sont plus rognées à l'écran, et l'image finale dessine chaque tôle à sa taille.
- Option « Tracer le contour de la tôle » : son texte d'aide dit maintenant ce qu'elle fait : ajouter un cadre autour des pièces posées (calque OUT_SHAPE). Le contour de la tôle est toujours dans le fichier.
- Rotations, « Autre » : vous pouvez taper un nombre à plusieurs chiffres, par exemple 12. Avant, le champ disparaissait dès le premier chiffre.
- Avant le calcul, la vue dessine toutes les tôles déclarées, chacune avec sa forme et à la même échelle, et non plus la première seulement.
- Une tôle presque carrée, un disque par exemple, n'est plus affichée tournée d'un quart de tour.

*EN*

- New: sheet imported from a DXF. In a "This device" project, the "Import a sheet (DXF)" button reads the outline of a sheet of any shape: disc, offcut, plate with notches. The nesting stays inside the true outline. Circles, arcs, ellipses, curves and polylines with arcs are read.
- Forbidden zones: in the import window, each inner outline of the drawing can be clicked to become a forbidden zone (hole already cut, defect, clamp position). No part is placed on it. Nothing is forbidden until you choose it, and the zones can be edited afterwards from the sheet's row.
- Reusing an offcut: the cutting file of an imported sheet can itself be imported as a sheet. The parts already cut appear there as inner outlines and are forbidden with one click; the next nesting places nothing on them.
- Result on an imported sheet: the preview, the thumbnail in the results list and the view during the nesting draw the true outline, with the forbidden zones in red. The density is measured on the real surface of the sheet. A "Forbidden zones clear" check is added to the existing checks, and the rectangular offcut is no longer shown for these sheets.
- Cutting file of an imported sheet: the true outline is on the BIN_BOUNDARY layer and the forbidden zones on the FORBIDDEN_ZONE layer, to be excluded from cutting in your machine software. The zero stays at the bottom-left corner of the rectangle around the sheet. The frame around the parts (OUT_SHAPE layer) is not drawn on these sheets.
- The shape of the sheet stays in your browser, like your parts: it is not sent.
- Free plan: you import the sheet, mark the zones, nest, and see the preview, the checks and the density. The cutting files of these nestings (DXF, ZIP, SheetCam .job) and the DXF view require the Unlimited plan; reusing an offcut goes through the downloaded cutting file, so it needs Unlimited.
- Nesting with two sheet formats: during the nesting, the parts of the larger sheet are no longer cropped on screen, and the final image draws each sheet at its own size.
- "Draw sheet outline on export" option: its help text now says what it does: it adds a frame around the placed parts (OUT_SHAPE layer). The sheet outline is always in the file.
- Rotations, "Other": you can type a number with several digits, 12 for example. Before, the field disappeared after the first digit.
- Before the nesting, the view draws every declared sheet, each with its shape and at the same scale, instead of the first one only.
- A nearly square sheet, a disc for example, is no longer displayed turned by a quarter turn.

*PT*

- Novo: chapa importada de um DXF. Num projeto «Este dispositivo», o botão «Importar uma chapa (DXF)» lê o contorno de uma chapa de qualquer forma: disco, retalho, placa com entalhes. O aninhamento fica dentro do contorno real. Círculos, arcos, elipses, curvas e polilinhas com arcos são lidos.
- Zonas proibidas: na janela de importação, cada contorno interior do desenho pode ser clicado para virar uma zona proibida (furo já cortado, defeito, posição de uma garra). Nenhuma peça é colocada nela. Nada é proibido enquanto você não escolher, e as zonas podem ser editadas depois a partir da linha da chapa.
- Reaproveitar um retalho: o arquivo de corte de uma chapa importada pode ser importado, por sua vez, como chapa. As peças já cortadas aparecem nele como contornos interiores e se proíbem com um clique; o cálculo seguinte não coloca nada sobre elas.
- Resultado de uma chapa importada: a pré-visualização, a miniatura na lista de resultados e a vista durante o cálculo desenham o contorno real, com as zonas proibidas em vermelho. A densidade é medida sobre a superfície real da chapa. Uma verificação «Zonas proibidas livres» se soma às verificações existentes, e o retalho retangular deixa de ser anunciado para essas chapas.
- Arquivo de corte de uma chapa importada: o contorno real fica na camada BIN_BOUNDARY e as zonas proibidas na camada FORBIDDEN_ZONE, a excluir do corte no seu software de comando. O zero continua no canto inferior esquerdo do retângulo que envolve a chapa. A moldura em volta das peças (camada OUT_SHAPE) não é desenhada nessas chapas.
- A forma da chapa fica no seu navegador, como as suas peças: não é enviada.
- Plano Free: você importa a chapa, marca as zonas, faz o aninhamento e vê a pré-visualização, as verificações e a densidade. Os arquivos de corte desses cálculos (DXF, ZIP, .job SheetCam) e a vista DXF exigem o plano Unlimited; reaproveitar um retalho passa pelo arquivo de corte baixado, portanto exige o Unlimited.
- Cálculo com dois formatos de chapa: durante o cálculo, as peças da chapa maior deixam de ser cortadas na tela, e a imagem final desenha cada chapa no seu tamanho.
- Opção «Desenhar contorno da chapa na exportação»: o texto de ajuda agora diz o que ela faz: adiciona uma moldura em volta das peças colocadas (camada OUT_SHAPE). O contorno da chapa está sempre no arquivo.
- Rotações, «Outro»: você pode digitar um número com vários dígitos, por exemplo 12. Antes, o campo desaparecia logo após o primeiro dígito.
- Antes do cálculo, a vista desenha todas as chapas declaradas, cada uma com a sua forma e na mesma escala, e não mais só a primeira.
- Uma chapa quase quadrada, um disco por exemplo, não é mais exibida girada em um quarto de volta.

*IT*

- Novità: lamiera importata da un DXF. In un progetto «Questo dispositivo», il pulsante «Importa una lamiera (DXF)» legge il contorno di una lamiera di forma qualsiasi: disco, ritaglio, piastra con intagli. Il nesting resta dentro il contorno reale. Cerchi, archi, ellissi, curve e polilinee ad archi vengono letti.
- Zone vietate: nella finestra di importazione, ogni contorno interno del disegno si può cliccare per diventare una zona vietata (foro già tagliato, difetto, posizione di una staffa). Nessun pezzo vi viene posato. Nulla è vietato finché non lo scegli, e le zone si modificano poi dalla riga della lamiera.
- Riprendere un ritaglio: il file di taglio di una lamiera importata si importa a sua volta come lamiera. I pezzi già tagliati vi compaiono come contorni interni e si possono vietare con un clic; il calcolo successivo non vi posa nulla.
- Risultato di una lamiera importata: l'anteprima, la miniatura nell'elenco dei risultati e la vista durante il calcolo disegnano il contorno reale, con le zone vietate in rosso. La densità è misurata sulla superficie reale della lamiera. Un controllo «Zone vietate libere» si aggiunge ai controlli esistenti, e il ritaglio rettangolare non viene più annunciato per queste lamiere.
- File di taglio di una lamiera importata: il contorno reale è sul livello BIN_BOUNDARY e le zone vietate sul livello FORBIDDEN_ZONE, da escludere dal taglio nel tuo software di comando. Lo zero resta nell'angolo in basso a sinistra del rettangolo che racchiude la lamiera. La cornice attorno ai pezzi (livello OUT_SHAPE) non viene disegnata su queste lamiere.
- La forma della lamiera resta nel tuo browser, come i tuoi pezzi: non viene inviata.
- Piano Free: importi la lamiera, segni le zone, fai il nesting e vedi l'anteprima, i controlli e la densità. I file di taglio di questi calcoli (DXF, ZIP, .job SheetCam) e la vista DXF richiedono il piano Unlimited; riprendere un ritaglio passa dal file di taglio scaricato, quindi richiede Unlimited.
- Calcolo con due formati di lamiera: durante il calcolo, i pezzi della lamiera più grande non vengono più tagliati sullo schermo, e l'immagine finale disegna ogni lamiera alla sua dimensione.
- Opzione «Disegna il contorno della lamiera all'esportazione»: il suo testo di aiuto ora dice cosa fa: aggiunge una cornice attorno ai pezzi posizionati (livello OUT_SHAPE). Il contorno della lamiera è sempre nel file.
- Rotazioni, «Altro»: puoi digitare un numero a più cifre, per esempio 12. Prima il campo spariva già alla prima cifra.
- Prima del calcolo, la vista disegna tutte le lamiere dichiarate, ciascuna con la sua forma e nella stessa scala, e non più solo la prima.
- Una lamiera quasi quadrata, un disco per esempio, non viene più mostrata ruotata di un quarto di giro.

*DE*

- Neu: aus einer DXF-Datei importiertes Blech. In einem Projekt „Dieses Gerät“ liest die Schaltfläche „Blech importieren (DXF)“ die Kontur eines Blechs beliebiger Form: Scheibe, Restblech, Platte mit Aussparungen. Die Verschachtelung bleibt innerhalb der echten Kontur. Kreise, Bögen, Ellipsen, Kurven und Polylinien mit Bögen werden gelesen.
- Gesperrte Zonen: Im Importfenster lässt sich jede Innenkontur der Zeichnung anklicken und wird zur gesperrten Zone (bereits geschnittenes Loch, Fehlstelle, Position einer Spannpratze). Es wird kein Teil darauf gelegt. Nichts ist gesperrt, solange Sie es nicht gewählt haben, und die Zonen lassen sich danach über die Zeile des Blechs ändern.
- Restblech weiterverwenden: Die Schnittdatei eines importierten Blechs lässt sich ihrerseits als Blech importieren. Die bereits geschnittenen Teile erscheinen darin als Innenkonturen und werden mit einem Klick gesperrt; die nächste Berechnung legt nichts darauf.
- Ergebnis eines importierten Blechs: Die Vorschau, die Miniaturansicht in der Ergebnisliste und die Ansicht während der Berechnung zeichnen die echte Kontur, mit den gesperrten Zonen in Rot. Die Dichte wird auf der tatsächlichen Fläche des Blechs gemessen. Eine Prüfung „Gesperrte Zonen frei“ kommt zu den bestehenden Prüfungen hinzu, und das rechteckige Restblech wird für diese Bleche nicht mehr angezeigt.
- Schnittdatei eines importierten Blechs: Die echte Kontur liegt auf der Ebene BIN_BOUNDARY und die gesperrten Zonen auf der Ebene FORBIDDEN_ZONE; beide schließen Sie in Ihrer Maschinensoftware vom Schneiden aus. Der Nullpunkt bleibt die untere linke Ecke des Rechtecks um das Blech. Der Rahmen um die Teile (Ebene OUT_SHAPE) wird auf diesen Blechen nicht gezeichnet.
- Die Form des Blechs bleibt in Ihrem Browser, wie Ihre Teile: Sie wird nicht gesendet.
- Free-Plan: Sie importieren das Blech, markieren die Zonen, verschachteln und sehen die Vorschau, die Prüfungen und die Dichte. Die Schnittdateien dieser Berechnungen (DXF, ZIP, SheetCam-.job) und die DXF-Ansicht erfordern den Unlimited-Plan; ein Restblech weiterzuverwenden geht über die heruntergeladene Schnittdatei und erfordert daher Unlimited.
- Berechnung mit zwei Blechformaten: Während der Berechnung werden die Teile des größeren Blechs auf dem Bildschirm nicht mehr abgeschnitten, und das Endbild zeichnet jedes Blech in seiner Größe.
- Option „Blechkontur im Export zeichnen“: Der Hilfetext sagt jetzt, was sie tut: Sie fügt einen Rahmen um die platzierten Teile hinzu (Ebene OUT_SHAPE). Die Blechkontur ist immer in der Datei.
- Rotationen, „Andere“: Sie können eine mehrstellige Zahl eingeben, zum Beispiel 12. Früher verschwand das Feld schon nach der ersten Ziffer.
- Vor der Berechnung zeichnet die Ansicht alle angegebenen Bleche, jedes mit seiner Form und im selben Maßstab, nicht mehr nur das erste.
- Ein fast quadratisches Blech, zum Beispiel eine Scheibe, wird nicht mehr um eine Vierteldrehung gedreht angezeigt.

*ES*

- Novedad: chapa importada de un DXF. En un proyecto «Este dispositivo», el botón «Importar una chapa (DXF)» lee el contorno de una chapa de cualquier forma: disco, sobrante, placa con muescas. El anidado se queda dentro del contorno real. Se leen círculos, arcos, elipses, curvas y polilíneas con arcos.
- Zonas prohibidas: en la ventana de importación, cada contorno interior del dibujo se puede pulsar para convertirse en una zona prohibida (agujero ya cortado, defecto, posición de una brida). No se coloca ninguna pieza en ella. Nada está prohibido hasta que lo elijas, y las zonas se modifican después desde la fila de la chapa.
- Reutilizar un sobrante: el archivo de corte de una chapa importada se puede importar a su vez como chapa. Las piezas ya cortadas aparecen en él como contornos interiores y se prohíben con un clic; el cálculo siguiente no coloca nada sobre ellas.
- Resultado de una chapa importada: la vista previa, la miniatura de la lista de resultados y la vista durante el cálculo dibujan el contorno real, con las zonas prohibidas en rojo. La densidad se mide sobre la superficie real de la chapa. Una comprobación «Zonas prohibidas libres» se suma a las existentes, y el sobrante rectangular ya no se anuncia para estas chapas.
- Archivo de corte de una chapa importada: el contorno real está en la capa BIN_BOUNDARY y las zonas prohibidas en la capa FORBIDDEN_ZONE, que debes excluir del corte en tu software de control. El cero sigue en la esquina inferior izquierda del rectángulo que rodea la chapa. El marco alrededor de las piezas (capa OUT_SHAPE) no se dibuja en estas chapas.
- La forma de la chapa se queda en tu navegador, como tus piezas: no se envía.
- Plan Free: importas la chapa, marcas las zonas, haces el anidado y ves la vista previa, las comprobaciones y la densidad. Los archivos de corte de estos cálculos (DXF, ZIP, .job de SheetCam) y la vista DXF requieren el plan Unlimited; reutilizar un sobrante pasa por el archivo de corte descargado, por lo que requiere Unlimited.
- Cálculo con dos formatos de chapa: durante el cálculo, las piezas de la chapa más grande ya no se recortan en pantalla, y la imagen final dibuja cada chapa a su tamaño.
- Opción «Dibujar el contorno de la chapa en la exportación»: su texto de ayuda ahora dice lo que hace: añade un marco alrededor de las piezas colocadas (capa OUT_SHAPE). El contorno de la chapa está siempre en el archivo.
- Rotaciones, «Otra»: puedes escribir un número de varias cifras, por ejemplo 12. Antes, el campo desaparecía tras la primera cifra.
- Antes del cálculo, la vista dibuja todas las chapas declaradas, cada una con su forma y a la misma escala, y no solo la primera.
- Una chapa casi cuadrada, un disco por ejemplo, ya no se muestra girada un cuarto de vuelta.

## V0.9.16

*FR*

- Import : un éclat de dessin plus fin que 0,1 mm (souvent un contour refermé presque sur lui-même) pouvait être gardé comme une pièce. Le calcul refusait alors toute l'imbrication. Une telle pièce est maintenant écartée à l'import, sur l'appareil comme sur le serveur et quel que soit son sens dans le dessin, avec le message « pièces trop petites pour être découpées ont été écartées ». Les autres pièces s'imbriquent normalement.
- Import sur le serveur : quand un fichier ne contient aucune pièce, la fiche en erreur en donne maintenant la raison (« Aucune pièce fermée trouvée dans ce fichier. »).
- « Éclater en pièces », sur une fiche importée par le serveur, ne crée plus de fiche pour une pièce écartée.

*EN*

- Import: a drawing sliver thinner than 0.1 mm (often an outline closed almost onto itself) could be kept as a part. The nesting was then refused as a whole. Such a part is now dropped at import, on the device and on the server alike and whatever its direction in the drawing, with the message "parts too small to cut were dropped". The other parts nest normally.
- Import on the server: when a file holds no part, the error card now gives the reason ("No closed part found in this file.").
- "Split into parts", on a card imported by the server, no longer creates a card for a dropped part.

*PT*

- Importação: uma lasca de desenho mais fina que 0,1 mm (muitas vezes um contorno fechado quase sobre si mesmo) podia ser mantida como uma peça. O cálculo recusava então todo o encaixe. Uma peça assim agora é descartada na importação, tanto no aparelho quanto no servidor e qualquer que seja o seu sentido no desenho, com a mensagem «peças pequenas demais para cortar foram descartadas». As outras peças são encaixadas normalmente.
- Importação no servidor: quando um arquivo não contém nenhuma peça, a ficha em erro agora diz o motivo («Nenhuma peça fechada encontrada neste arquivo.»).
- «Separar em peças», numa ficha importada pelo servidor, não cria mais uma ficha para uma peça descartada.

*IT*

- Importazione: una scheggia di disegno più sottile di 0,1 mm (spesso un contorno richiuso quasi su se stesso) poteva essere tenuta come un pezzo. Il calcolo rifiutava allora tutto il nesting. Un pezzo così viene ora scartato all'importazione, sul dispositivo come sul server e qualunque sia il suo verso nel disegno, con il messaggio «pezzi troppo piccoli per essere tagliati sono stati scartati». Gli altri pezzi vengono inseriti normalmente.
- Importazione sul server: quando un file non contiene nessun pezzo, la scheda in errore ne indica ora il motivo («Nessun pezzo chiuso trovato in questo file.»).
- «Separa in pezzi», su una scheda importata dal server, non crea più una scheda per un pezzo scartato.

*DE*

- Import: Ein Zeichnungssplitter, der dünner als 0,1 mm ist (oft eine Kontur, die fast auf sich selbst geschlossen ist), konnte als Teil behalten werden. Die Berechnung lehnte dann die gesamte Verschachtelung ab. Ein solches Teil wird jetzt beim Import verworfen, auf dem Gerät wie auf dem Server und unabhängig von seiner Richtung in der Zeichnung, mit der Meldung „zu kleine Teile wurden verworfen“. Die anderen Teile werden normal verschachtelt.
- Import auf dem Server: Wenn eine Datei kein Teil enthält, nennt die Fehlerkarte jetzt den Grund („Kein geschlossenes Teil in dieser Datei gefunden.“).
- „In Einzelteile zerlegen“ erzeugt bei einer vom Server importierten Karte keine Karte mehr für ein verworfenes Teil.

*ES*

- Importación: una esquirla de dibujo más fina que 0,1 mm (a menudo un contorno cerrado casi sobre sí mismo) podía conservarse como una pieza. El cálculo rechazaba entonces todo el anidado. Una pieza así ahora se descarta en la importación, tanto en el dispositivo como en el servidor y sea cual sea su sentido en el dibujo, con el mensaje «piezas demasiado pequeñas para cortar han sido descartadas». Las demás piezas se anidan con normalidad.
- Importación en el servidor: cuando un archivo no contiene ninguna pieza, la ficha en error indica ahora el motivo («No se ha encontrado ninguna pieza cerrada en este archivo.»).
- «Separar en piezas», en una ficha importada por el servidor, ya no crea una ficha para una pieza descartada.

## V0.9.15

*FR*

- « Imbriquer dans les trous », pièces à paroi fine, lettres et plaques très ajourées : pour rendre un trou utilisable, l'application ouvre un passage étroit entre le trou et le bord de la pièce. Sur une paroi fine, un trait de lettre ou entre deux trous voisins, ce passage pouvait effacer de la matière ou couper la pièce en morceaux pour le calcul. Une autre pièce pouvait alors être posée trop près, ou l'imbrication était refusée au contrôle final (« chevauchements mesurés ») et remboursée. Un trou n'est maintenant ouvert que si son passage n'abîme pas la pièce. Sinon il reste fermé pendant le calcul ; de petites pièces peuvent encore y être rangées à la fin.
- Import sur l'appareil : dans un petit dessin, une pièce dont le contour est touché par un trait ouvert (ligne de pliage ou de gravure) pouvait disparaître. Elle est maintenant lue comme sur le serveur.

*EN*

- "Nest parts inside holes", parts with thin walls, letters and plates with many holes: to make a hole usable, the application opens a narrow passage between the hole and the edge of the part. On a thin wall, a letter stroke or between two neighbouring holes, this passage could erase material or cut the part into pieces for the nesting. Another part could then be placed too close, or the nesting was refused by the final check ("measured overlaps") and refunded. A hole is now opened only if its passage does not damage the part. Otherwise it stays closed during the nesting; small parts can still be put into it at the end.
- Import on the device: in a small drawing, a part whose outline is touched by an open line (bend or engraving line) could disappear. It is now read as on the server.

*PT*

- Encaixe de peças nos furos, peças de parede fina, letras e chapas muito vazadas: para tornar um furo utilizável, o aplicativo abre uma passagem estreita entre o furo e a borda da peça. Numa parede fina, num traço de letra ou entre dois furos vizinhos, essa passagem podia apagar material ou cortar a peça em pedaços para o cálculo. Outra peça podia então ser colocada perto demais, ou o encaixe era recusado na verificação final («sobreposições medidas») e reembolsado. Um furo agora só é aberto se a passagem não danificar a peça. Caso contrário ele fica fechado durante o cálculo; peças pequenas ainda podem ser colocadas nele no final.
- Importação no aparelho: num desenho pequeno, uma peça cujo contorno é tocado por um traço aberto (linha de dobra ou de gravação) podia desaparecer. Agora ela é lida como no servidor.

*IT*

- Inserimento dei pezzi nei fori, pezzi con parete sottile, lettere e lamiere molto forate: per rendere utilizzabile un foro, l'applicazione apre un passaggio stretto tra il foro e il bordo del pezzo. Su una parete sottile, un tratto di lettera o tra due fori vicini, questo passaggio poteva cancellare del materiale o tagliare il pezzo in più parti per il calcolo. Un altro pezzo poteva allora essere posato troppo vicino, oppure il nesting veniva rifiutato dal controllo finale («sovrapposizioni misurate») e rimborsato. Un foro viene ora aperto solo se il suo passaggio non danneggia il pezzo. Altrimenti resta chiuso durante il calcolo; dei pezzi piccoli possono ancora esservi inseriti alla fine.
- Importazione sul dispositivo: in un disegno piccolo, un pezzo il cui contorno è toccato da un tratto aperto (linea di piega o di incisione) poteva sparire. Ora viene letto come sul server.

*DE*

- Teile in Löchern verschachteln, Teile mit dünner Wand, Buchstaben und stark durchbrochene Tafeln: Um ein Loch nutzbar zu machen, öffnet die Anwendung einen schmalen Durchgang zwischen dem Loch und dem Rand des Teils. An einer dünnen Wand, einem Buchstabenstrich oder zwischen zwei benachbarten Löchern konnte dieser Durchgang Material entfernen oder das Teil für die Berechnung in Stücke schneiden. Ein anderes Teil konnte dann zu nah platziert werden, oder die Verschachtelung wurde bei der Endprüfung abgelehnt („gemessene Überlappungen“) und erstattet. Ein Loch wird jetzt nur geöffnet, wenn sein Durchgang das Teil nicht beschädigt. Andernfalls bleibt es während der Berechnung geschlossen; kleine Teile können am Ende trotzdem noch hineingelegt werden.
- Import auf dem Gerät: In einer kleinen Zeichnung konnte ein Teil verschwinden, dessen Kontur von einer offenen Linie (Biege- oder Gravurlinie) berührt wird. Es wird jetzt wie auf dem Server gelesen.

*ES*

- Anidado de piezas en los agujeros, piezas de pared fina, letras y chapas muy caladas: para que un agujero se pueda usar, la aplicación abre un paso estrecho entre el agujero y el borde de la pieza. En una pared fina, un trazo de letra o entre dos agujeros vecinos, ese paso podía borrar material o cortar la pieza en trozos para el cálculo. Otra pieza podía entonces colocarse demasiado cerca, o el anidado se rechazaba en la comprobación final («solapamientos medidos») y se reembolsaba. Ahora un agujero solo se abre si su paso no daña la pieza. Si no, queda cerrado durante el cálculo; al final todavía se pueden colocar piezas pequeñas en él.
- Importación en el dispositivo: en un dibujo pequeño, una pieza cuyo contorno es tocado por un trazo abierto (línea de plegado o de grabado) podía desaparecer. Ahora se lee como en el servidor.

## V0.9.14

*FR*

- Dessins éclatés en pièces, cadres à paroi très fine : dans un calcul fait sur l'appareil, un cadre dont la paroi fait moins de 0,7 mm environ n'était pas reconnu comme une pièce. Ses tracés partaient avec la petite pièce dessinée en son milieu, et le fichier de coupe pouvait contenir des tracés posés sur d'autres pièces ou hors de la tôle alors que le rapport était vert. Le cadre est maintenant une pièce à part entière, placée et contrôlée comme les autres.
- Pièces dont une découpe passe très près d'un bord : sur l'appareil, une telle pièce pouvait disparaître à l'import. Elle est maintenant lue comme sur le serveur.
- « Imbriquer dans les trous » : sur certaines pièces, la zone réservée à la pièce débordait dans une de ses découpes. Ce débordement est corrigé.

*EN*

- Drawings split into parts, frames with a very thin wall: in a nesting run on the device, a frame whose wall is thinner than about 0.7 mm was not recognised as a part. Its lines travelled with the small part drawn in its middle, and the cut file could contain lines lying over other parts or outside the sheet while the report was green. The frame is now a part of its own, placed and checked like the others.
- Parts with a cutout very close to an edge: on the device, such a part could disappear at import. It is now read as on the server.
- "Nest parts inside holes": on some parts, the area reserved for the part spilled into one of its cutouts. This spill is fixed.

*PT*

- Desenhos separados em peças, molduras de parede muito fina: num cálculo feito no aparelho, uma moldura com parede de menos de cerca de 0,7 mm não era reconhecida como peça. Os seus traços seguiam com a pequena peça desenhada no meio, e o arquivo de corte podia conter traços sobre outras peças ou fora da chapa enquanto o relatório estava verde. A moldura agora é uma peça própria, posicionada e verificada como as outras.
- Peças com um recorte muito perto de uma borda: no aparelho, uma peça assim podia desaparecer na importação. Agora ela é lida como no servidor.
- Encaixe de peças nos furos: em algumas peças, a área reservada para a peça invadia um dos seus recortes. Essa invasão foi corrigida.

*IT*

- Disegni separati in pezzi, cornici con parete molto sottile: in un calcolo fatto sul dispositivo, una cornice con parete inferiore a circa 0,7 mm non era riconosciuta come pezzo. I suoi tracciati seguivano il piccolo pezzo disegnato al suo interno, e il file di taglio poteva contenere tracciati sopra altri pezzi o fuori dalla lamiera mentre il rapporto era verde. La cornice è ora un pezzo a sé, posizionato e controllato come gli altri.
- Pezzi con un'apertura molto vicina a un bordo: sul dispositivo, un pezzo di questo tipo poteva sparire all'importazione. Ora viene letto come sul server.
- Inserimento dei pezzi nei fori: su alcuni pezzi, la zona riservata al pezzo sconfinava in una delle sue aperture. Questo sconfinamento è corretto.

*DE*

- In Teile zerlegte Zeichnungen, Rahmen mit sehr dünner Wand: Bei einer Berechnung auf dem Gerät wurde ein Rahmen mit einer Wandstärke unter etwa 0,7 mm nicht als Teil erkannt. Seine Linien wanderten mit dem kleinen Teil, das in seiner Mitte gezeichnet ist, und die Schneiddatei konnte Linien über anderen Teilen oder außerhalb der Tafel enthalten, während der Bericht grün war. Der Rahmen ist jetzt ein eigenes Teil, das wie die anderen platziert und geprüft wird.
- Teile mit einem Ausschnitt sehr nah an einer Kante: Auf dem Gerät konnte ein solches Teil beim Import verschwinden. Es wird jetzt wie auf dem Server gelesen.
- Teile in Löchern verschachteln: Bei manchen Teilen ragte der für das Teil reservierte Bereich in einen seiner Ausschnitte hinein. Das ist behoben.

*ES*

- Dibujos separados en piezas, marcos de pared muy fina: en un cálculo hecho en el dispositivo, un marco con una pared de menos de unos 0,7 mm no se reconocía como pieza. Sus trazos se iban con la pieza pequeña dibujada en su centro, y el archivo de corte podía contener trazos sobre otras piezas o fuera de la chapa mientras el informe estaba en verde. El marco es ahora una pieza propia, colocada y comprobada como las demás.
- Piezas con un recorte muy cerca de un borde: en el dispositivo, una pieza así podía desaparecer al importar. Ahora se lee como en el servidor.
- Anidado de piezas en los agujeros: en algunas piezas, la zona reservada para la pieza invadía uno de sus recortes. Esa invasión está corregida.

## V0.9.13

*FR*

- Espacement tenu sur toutes les pièces : sur certaines pièces, la marge calculée autour de la pièce était un peu plus petite que demandé, et deux pièces pouvaient se retrouver à 1,95 mm pour 2 mm demandés. L'espacement demandé est maintenant tenu. Sur ces pièces le calcul peut prendre un peu plus de temps.
- Pièces en spirale ou à traits très fins : deux pièces de ce type pouvaient être posées l'une contre l'autre sans avertissement. Elles gardent maintenant l'espacement demandé, et l'application les nomme pour que vous les vérifiiez avant de découper.
- Avertissement sur les pièces à traits fins : il ne s'affichait plus dans le rapport depuis la V0.9.9. Il s'affiche de nouveau, pour un calcul sur l'appareil comme sur le serveur, et il nomme les bons fichiers même quand des pièces sont rangées dans les trous d'autres pièces.
- Choix du meilleur résultat : quand le contrôle final retire une pièce d'une disposition, cette disposition ne passe plus devant une disposition complète.

*EN*

- Spacing held on every part: on some parts, the margin computed around the part was slightly smaller than requested, and two parts could end up 1.95 mm apart for 2 mm requested. The requested spacing is now held. On these parts the nesting can take a little longer.
- Spiral parts or parts with very thin strokes: two such parts could be placed against each other without any warning. They now keep the requested spacing, and the application names them so that you can check them before cutting.
- Warning about parts with thin strokes: it had stopped showing in the report since V0.9.9. It shows again, for a nesting on the device as well as on the server, and it names the right files even when parts are nested inside the holes of other parts.
- Choice of the best result: when the final check removes a part from a layout, that layout no longer ranks ahead of a complete layout.

*PT*

- Espaçamento mantido em todas as peças: em algumas peças, a margem calculada em volta da peça era um pouco menor do que o pedido, e duas peças podiam ficar a 1,95 mm para 2 mm pedidos. O espaçamento pedido agora é respeitado. Nessas peças o cálculo pode demorar um pouco mais.
- Peças em espiral ou com traços muito finos: duas peças deste tipo podiam ser colocadas uma contra a outra sem aviso. Agora mantêm o espaçamento pedido, e o aplicativo informa o nome delas para que você as verifique antes de cortar.
- Aviso sobre peças com traços finos: ele não aparecia mais no relatório desde a V0.9.9. Ele volta a aparecer, tanto num cálculo no aparelho como no servidor, e informa os arquivos certos mesmo quando há peças encaixadas nos furos de outras peças.
- Escolha do melhor resultado: quando a verificação final retira uma peça de uma disposição, essa disposição não passa mais à frente de uma disposição completa.

*IT*

- Spaziatura mantenuta su tutti i pezzi: su alcuni pezzi, il margine calcolato attorno al pezzo era leggermente più piccolo del richiesto, e due pezzi potevano trovarsi a 1,95 mm per 2 mm richiesti. La spaziatura richiesta è ora rispettata. Su questi pezzi il calcolo può richiedere un po' più di tempo.
- Pezzi a spirale o con tratti molto sottili: due pezzi di questo tipo potevano essere posati uno contro l'altro senza avviso. Ora mantengono la spaziatura richiesta, e l'applicazione li nomina perché possiate verificarli prima del taglio.
- Avviso sui pezzi con tratti sottili: non compariva più nel rapporto dalla V0.9.9. Ora compare di nuovo, per un calcolo sul dispositivo come sul server, e nomina i file giusti anche quando dei pezzi sono inseriti nei fori di altri pezzi.
- Scelta del risultato migliore: quando il controllo finale toglie un pezzo da una disposizione, quella disposizione non passa più davanti a una disposizione completa.

*DE*

- Abstand bei allen Teilen eingehalten: Bei manchen Teilen war der um das Teil berechnete Rand etwas kleiner als gewünscht, und zwei Teile konnten bei gewünschten 2 mm nur 1,95 mm auseinanderliegen. Der gewünschte Abstand wird jetzt eingehalten. Bei diesen Teilen kann die Berechnung etwas länger dauern.
- Spiralförmige Teile oder Teile mit sehr dünnen Linien: Zwei solche Teile konnten ohne Warnung aneinandergelegt werden. Sie halten jetzt den gewünschten Abstand ein, und die Anwendung nennt sie, damit Sie sie vor dem Schneiden prüfen können.
- Warnung zu Teilen mit dünnen Linien: Sie erschien seit V0.9.9 nicht mehr im Bericht. Sie erscheint jetzt wieder, bei einer Berechnung auf dem Gerät wie auf dem Server, und nennt die richtigen Dateien, auch wenn Teile in den Löchern anderer Teile liegen.
- Wahl des besten Ergebnisses: Wenn die Schlusskontrolle ein Teil aus einer Anordnung entfernt, steht diese Anordnung nicht mehr vor einer vollständigen Anordnung.

*ES*

- Espaciado mantenido en todas las piezas: en algunas piezas, el margen calculado alrededor de la pieza era un poco menor de lo pedido, y dos piezas podían quedar a 1,95 mm para 2 mm pedidos. El espaciado pedido se respeta ahora. En esas piezas el cálculo puede tardar un poco más.
- Piezas en espiral o con trazos muy finos: dos piezas de este tipo podían colocarse una contra otra sin aviso. Ahora mantienen el espaciado pedido, y la aplicación las nombra para que las compruebe antes de cortar.
- Aviso sobre piezas con trazos finos: había dejado de mostrarse en el informe desde la V0.9.9. Vuelve a mostrarse, tanto en un cálculo en el dispositivo como en el servidor, y nombra los archivos correctos incluso cuando hay piezas colocadas en los huecos de otras piezas.
- Elección del mejor resultado: cuando el control final retira una pieza de una disposición, esa disposición ya no pasa por delante de una disposición completa.

## V0.9.12

*FR*

- Petits travaux : quelques petites pièces sur une grande tôle (un rectangle de 40 × 100 mm avec les réglages d'usine, par exemple) pouvaient arrêter le calcul. Ils aboutissent maintenant.
- Pièces qui ne tiennent pas : une pièce tout juste trop grande pour la tôle, ou juste à sa cote, est maintenant refusée en la nommant, au lieu d'un arrêt inexpliqué. Le calcul entier est alors refusé, même si les autres pièces tiennent : réduisez l'espacement, prenez une tôle plus grande ou retirez cette pièce, puis relancez.
- Calcul en échec : quand un calcul échoue, ou que le serveur refuse de le lancer (un autre calcul en cours, par exemple), le message apparaît maintenant à l'écran au lieu de rester plus bas dans la page, et vous pouvez relancer tout de suite.
- Calcul sur l'appareil : la vue en direct est amenée à l'écran dès le début du calcul, comme c'était déjà le cas sur le serveur.
- Dernière étape d'optimisation : si elle s'arrête, vos pièces sont quand même livrées, et une note sur la carte prévient que la disposition peut consommer plus de matière que d'habitude.
- Page de connexion par e-mail : elle s'ouvre maintenant sur la connexion, et non plus sur la création de compte.
- Résultat plus lisible : une seule densité partout (aire des pièces sur aire des tôles), le badge « Terminé » seulement quand le calcul est vraiment fini, la longueur de tôle utilisée pendant la recherche, des options nommées par leur sens, et le bloc « Matière à prévoir » en tête du rapport.
- Rapport : les deux boutons d'export s'appellent « Copier le rapport » et « Exporter CSV », et le tableau par tôle se lit sur téléphone.
- Refus et échecs : une pièce trop grande est signalée sous le bouton d'imbrication, avec la raison ; les messages venus du serveur sont traduits et nomment le fichier.
- Abonnement : la fenêtre dit ce que chaque offre débloque, que la carte est demandée, le montant et la date du premier prélèvement ; sur la page des offres, un compte gratuit peut démarrer l'essai d'Unlimited ou de Pro sans quitter la page.
- Fichier de coupe plus fidèle : les arcs des polylignes anciennes restent des arcs (ils sortaient en segments droits) ; les blocs à échelle inégale, en miroir ou répétés (MINSERT) sont importés à la bonne place ; en SVG, les formes cachées dans <defs> ne deviennent plus des pièces, <use> est pris en charge et une largeur en pourcentage garde la bonne échelle.
- Alertes à l'import : l'application prévient quand des traits ne seront pas découpés (entités hors de toute pièce, espace papier, textes et cotes) et quand des arcs de polyligne sont imbriqués comme des segments droits.
- Fichiers lourds ou abîmés : l'import est plus rapide, et un fichier corrompu est refusé ou ignoré proprement au lieu de figer l'onglet.
- Espacement tenu sur les courbes : l'espacement demandé est maintenant respecté sur les vraies courbes du fichier de coupe, grâce à une petite marge (0,12 mm au plus) ajoutée pour les pièces à courbes. Rien ne change pour les pièces à bords droits. Une pièce courbe calée exactement à la cote de la tôle peut être refusée : le message indique la marge.
- Bouton « Réduire l'espacement à X mm » : il applique bien X, et non plus la moitié.
- Page projet : les pièces et leurs quantités sont affichées en premier, le bouton d'imbrication reste visible, et après un calcul sur le serveur la vue centrale montre le résultat.
- Téléphone et thème sombre : l'en-tête et le tableau des offres tiennent sur un petit écran, et les textes illisibles du thème sombre sont corrigés.
- Nouveautés : cette page s'affiche maintenant dans les six langues.
- Fichiers par tôle du serveur : ils sont numérotés de 1 à N même quand un format de tôle reste vide.

*EN*

- Small jobs: a few small parts on a large sheet (a 40 × 100 mm rectangle with the factory settings, for example) could stop the nesting. They now complete.
- Parts that do not fit: a part just too large for the sheet, or right at its exact size, is now refused by name instead of an unexplained stop. The whole nesting is then refused, even if the other parts fit: reduce the spacing, use a larger sheet or remove that part, then start again.
- Failed nesting: when a nesting fails, or the server refuses to start it (another nesting already running, for example), the message now appears on screen instead of staying further down the page, and you can start again right away.
- On-device nesting: the live view is brought on screen as soon as the nesting starts, as it already was on the server.
- Final optimisation step: if it stops, your parts are still delivered, and a note on the card warns that the layout may use more material than usual.
- Email login page: it now opens on login rather than on account creation.
- Clearer result: a single density everywhere (area of the parts over area of the sheets), the "Done" badge only when the nesting is really finished, the sheet length used shown during the search, options named by what they mean, and the "Material to plan" block at the top of the report.
- Report: the two export buttons are called "Copy report" and "Export CSV", and the per-sheet table can be read on a phone.
- Refusals and failures: a part that is too large is flagged under the nesting button, with the reason; messages coming from the server are translated and name the file.
- Subscription: the window says what each plan unlocks, that a card is required, the amount and the date of the first charge; on the plans page, a free account can start the Unlimited or Pro trial without leaving the page.
- More faithful cutting file: the arcs of old polylines stay arcs (they used to come out as straight segments); blocks with uneven scale, mirrored or repeated (MINSERT) are imported in the right place; in SVG, shapes hidden in <defs> no longer become parts, <use> is supported and a width in percent keeps the right scale.
- Import warnings: the app warns when some lines will not be cut (entities outside any part, paper space, texts and dimensions) and when polyline arcs are nested as straight segments.
- Heavy or damaged files: import is faster, and a corrupted file is cleanly refused or ignored instead of freezing the tab.
- Spacing held on curves: the requested spacing is now respected on the real curves of the cutting file, thanks to a small margin (0.12 mm at most) added for parts with curves. Nothing changes for parts with straight edges. A curved part fitted exactly to the sheet size may be refused: the message states the margin.
- "Reduce spacing to X mm" button: it now applies X, not half of it.
- Project page: the parts and their quantities are shown first, the nesting button stays visible, and after a nesting on the server the central view shows the result.
- Phone and dark theme: the header and the plans table fit on a small screen, and the unreadable texts of the dark theme are fixed.
- What's new: this page is now shown in all six languages.
- Server sheet files: they are numbered from 1 to N even when a sheet format stays empty.

*PT*

- Trabalhos pequenos: algumas peças pequenas em uma chapa grande (um retângulo de 40 × 100 mm com as configurações de fábrica, por exemplo) podiam interromper o cálculo. Agora eles são concluídos.
- Peças que não cabem: uma peça um pouco grande demais para a chapa, ou exatamente na medida dela, agora é recusada pelo nome, em vez de uma parada sem explicação. O cálculo inteiro é então recusado, mesmo que as outras peças caibam: reduza o espaçamento, use uma chapa maior ou remova essa peça e reinicie.
- Cálculo com falha: quando um cálculo falha, ou o servidor se recusa a iniciá-lo (outro cálculo em andamento, por exemplo), a mensagem agora aparece na tela em vez de ficar mais abaixo na página, e você pode reiniciar em seguida.
- Cálculo no dispositivo: a visualização ao vivo é trazida para a tela assim que o cálculo começa, como já acontecia no servidor.
- Última etapa de otimização: se ela parar, suas peças continuam sendo entregues, e uma nota no cartão avisa que o layout pode usar mais material do que o normal.
- Página de login por e-mail: agora ela abre no login, e não mais na criação de conta.
- Resultado mais legível: uma única densidade em todo lugar (área das peças sobre área das chapas), o selo "Concluído" somente quando o cálculo realmente terminou, o comprimento de chapa usado durante a busca, opções nomeadas pelo seu sentido e o bloco "Material a prever" no topo do relatório.
- Relatório: os dois botões de exportação se chamam "Copiar relatório" e "Exportar CSV", e a tabela por chapa pode ser lida no celular.
- Recusas e falhas: uma peça grande demais é sinalizada sob o botão de cálculo, com o motivo; as mensagens vindas do servidor são traduzidas e citam o arquivo.
- Assinatura: a janela diz o que cada plano libera, que o cartão é solicitado, o valor e a data da primeira cobrança; na página dos planos, uma conta gratuita pode iniciar o teste do Unlimited ou do Pro sem sair da página.
- Arquivo de corte mais fiel: os arcos das polilinhas antigas continuam sendo arcos (saíam como segmentos retos); os blocos com escala desigual, espelhados ou repetidos (MINSERT) são importados no lugar certo; em SVG, as formas escondidas em <defs> não viram mais peças, <use> é suportado e uma largura em porcentagem mantém a escala certa.
- Alertas na importação: o aplicativo avisa quando traços não serão cortados (entidades fora de qualquer peça, espaço papel, textos e cotas) e quando arcos de polilinha são encaixados como segmentos retos.
- Arquivos pesados ou danificados: a importação é mais rápida, e um arquivo corrompido é recusado ou ignorado corretamente em vez de travar a aba.
- Espaçamento mantido nas curvas: o espaçamento pedido agora é respeitado nas curvas reais do arquivo de corte, graças a uma pequena margem (0,12 mm no máximo) adicionada para as peças com curvas. Nada muda para as peças de bordas retas. Uma peça curva ajustada exatamente à medida da chapa pode ser recusada: a mensagem indica a margem.
- Botão "Reduzir o espaçamento para X mm": ele aplica de fato X, e não mais a metade.
- Página do projeto: as peças e suas quantidades aparecem primeiro, o botão de cálculo continua visível e, depois de um cálculo no servidor, a visualização central mostra o resultado.
- Celular e tema escuro: o cabeçalho e a tabela dos planos cabem em uma tela pequena, e os textos ilegíveis do tema escuro foram corrigidos.
- Novidades: esta página agora é exibida nos seis idiomas.
- Arquivos por chapa do servidor: eles são numerados de 1 a N mesmo quando um formato de chapa fica vazio.

*IT*

- Lavori piccoli: pochi pezzi piccoli su una lamiera grande (per esempio un rettangolo di 40 × 100 mm con le impostazioni di fabbrica) potevano fermare il calcolo. Ora vanno a buon fine.
- Pezzi che non stanno: un pezzo appena troppo grande per la lamiera, o proprio alla sua misura esatta, ora viene rifiutato indicandone il nome, invece di un arresto senza spiegazione. L'intero calcolo viene allora rifiutato, anche se gli altri pezzi ci stanno: riduci la spaziatura, usa una lamiera più grande o rimuovi quel pezzo, poi rilancia.
- Calcolo non riuscito: quando un calcolo non riesce, o il server rifiuta di avviarlo (per esempio perché un altro calcolo è in corso), il messaggio ora compare sullo schermo invece di restare più in basso nella pagina, e puoi rilanciarlo subito.
- Calcolo sul dispositivo: la vista in diretta viene portata sullo schermo appena il calcolo parte, come già avveniva sul server.
- Ultima fase di ottimizzazione: se si ferma, i tuoi pezzi vengono comunque consegnati, e una nota sulla scheda avvisa che la disposizione può usare più materiale del solito.
- Pagina di accesso via email: ora si apre sull'accesso e non più sulla creazione dell'account.
- Risultato più leggibile: una sola densità ovunque (area dei pezzi sull'area delle lamiere), il badge "Completato" solo quando il calcolo è davvero finito, la lunghezza di lamiera usata durante la ricerca, opzioni chiamate col loro significato e il blocco "Materiale da pianificare" in testa al rapporto.
- Rapporto: i due pulsanti di esportazione si chiamano "Copia il rapporto" ed "Esporta CSV", e la tabella per lamiera si legge su telefono.
- Rifiuti e errori: un pezzo troppo grande viene segnalato sotto il pulsante di calcolo, con il motivo; i messaggi che arrivano dal server sono tradotti e indicano il file.
- Abbonamento: la finestra dice cosa sblocca ogni piano, che la carta viene richiesta, l'importo e la data del primo addebito; nella pagina dei piani, un account gratuito può avviare la prova di Unlimited o di Pro senza lasciare la pagina.
- File di taglio più fedele: gli archi delle polilinee vecchie restano archi (uscivano come segmenti retti); i blocchi con scala disuguale, speculari o ripetuti (MINSERT) vengono importati nel punto giusto; in SVG, le forme nascoste in <defs> non diventano più pezzi, <use> è supportato e una larghezza in percentuale mantiene la scala giusta.
- Avvisi all'importazione: l'applicazione avvisa quando alcuni tratti non verranno tagliati (entità fuori da ogni pezzo, spazio carta, testi e quote) e quando gli archi di polilinea vengono disposti come segmenti retti.
- File pesanti o danneggiati: l'importazione è più veloce, e un file corrotto viene rifiutato o ignorato correttamente invece di bloccare la scheda.
- Spaziatura mantenuta sulle curve: la spaziatura richiesta è ora rispettata sulle vere curve del file di taglio, grazie a un piccolo margine (0,12 mm al massimo) aggiunto per i pezzi con curve. Non cambia nulla per i pezzi con bordi retti. Un pezzo curvo portato esattamente alla misura della lamiera può essere rifiutato: il messaggio indica il margine.
- Pulsante "Riduci la spaziatura a X mm": applica davvero X, e non più la metà.
- Pagina del progetto: i pezzi e le loro quantità vengono mostrati per primi, il pulsante di calcolo resta visibile e, dopo un calcolo sul server, la vista centrale mostra il risultato.
- Telefono e tema scuro: l'intestazione e la tabella dei piani stanno su uno schermo piccolo, e i testi illeggibili del tema scuro sono stati corretti.
- Novità: questa pagina ora viene mostrata nelle sei lingue.
- File per lamiera del server: sono numerati da 1 a N anche quando un formato di lamiera resta vuoto.

*DE*

- Kleine Aufträge: Einige kleine Teile auf einem großen Blech (zum Beispiel ein Rechteck von 40 × 100 mm mit den Werkseinstellungen) konnten die Berechnung stoppen. Sie werden jetzt abgeschlossen.
- Teile, die nicht passen: Ein Teil, das knapp zu groß für das Blech ist oder genau dem Blechmaß entspricht, wird jetzt mit seinem Namen abgelehnt statt mit einem unerklärten Abbruch. Die gesamte Berechnung wird dann abgelehnt, auch wenn die anderen Teile passen: Verringern Sie den Abstand, wählen Sie ein größeres Blech oder entfernen Sie dieses Teil und starten Sie neu.
- Fehlgeschlagene Berechnung: Wenn eine Berechnung fehlschlägt oder der Server sie nicht startet (zum Beispiel weil bereits eine andere läuft), erscheint die Meldung jetzt auf dem Bildschirm, statt weiter unten auf der Seite zu bleiben, und Sie können sofort neu starten.
- Berechnung auf dem Gerät: Die Live-Ansicht wird gleich beim Start der Berechnung auf den Bildschirm geholt, wie schon auf dem Server.
- Letzter Optimierungsschritt: Wenn er abbricht, werden Ihre Teile trotzdem geliefert, und ein Hinweis auf der Karte warnt, dass die Anordnung mehr Material als üblich verbrauchen kann.
- Seite für die E-Mail-Anmeldung: Sie öffnet sich jetzt bei der Anmeldung statt bei der Kontoerstellung.
- Besser lesbares Ergebnis: überall nur eine Dichte (Fläche der Teile im Verhältnis zur Fläche der Bleche), das Kennzeichen „Fertig“ nur, wenn die Berechnung wirklich abgeschlossen ist, die verwendete Blechlänge schon während der Suche, Optionen mit sprechenden Namen und der Block „Zu planendes Material“ am Anfang des Berichts.
- Bericht: Die beiden Export-Schaltflächen heißen „Bericht kopieren“ und „CSV-Export“, und die Tabelle pro Blech lässt sich auf dem Smartphone lesen.
- Ablehnungen und Fehler: Ein zu großes Teil wird unter der Schaltfläche zur Berechnung mit dem Grund angezeigt; Meldungen vom Server werden übersetzt und nennen die Datei.
- Abo: Das Fenster sagt, was jedes Angebot freischaltet, dass die Karte verlangt wird, den Betrag und das Datum der ersten Abbuchung; auf der Angebotsseite kann ein kostenloses Konto die Testphase von Unlimited oder Pro starten, ohne die Seite zu verlassen.
- Genauere Schneiddatei: Die Bögen alter Polylinien bleiben Bögen (sie kamen als gerade Segmente heraus); Blöcke mit ungleichem Maßstab, gespiegelte oder wiederholte Blöcke (MINSERT) werden an der richtigen Stelle importiert; bei SVG werden in <defs> versteckte Formen nicht mehr zu Teilen, <use> wird unterstützt und eine Breite in Prozent behält den richtigen Maßstab.
- Warnungen beim Import: Die Anwendung warnt, wenn Linien nicht geschnitten werden (Objekte außerhalb jedes Teils, Papierbereich, Texte und Bemaßungen) und wenn Polylinienbögen wie gerade Segmente verschachtelt werden.
- Große oder beschädigte Dateien: Der Import ist schneller, und eine beschädigte Datei wird sauber abgelehnt oder übergangen, statt den Tab einzufrieren.
- Abstand auf Kurven eingehalten: Der gewünschte Abstand wird jetzt auf den echten Kurven der Schneiddatei eingehalten, dank einer kleinen Zugabe (höchstens 0,12 mm) für Teile mit Kurven. Bei Teilen mit geraden Kanten ändert sich nichts. Ein gekrümmtes Teil, das genau auf das Blechmaß passt, kann abgelehnt werden: Die Meldung nennt die Zugabe.
- Schaltfläche „Abstand auf X mm verringern“: Sie wendet jetzt tatsächlich X an, nicht mehr die Hälfte.
- Projektseite: Die Teile und ihre Mengen werden zuerst angezeigt, die Schaltfläche zur Berechnung bleibt sichtbar, und nach einer Berechnung auf dem Server zeigt die zentrale Ansicht das Ergebnis.
- Smartphone und dunkles Design: Die Kopfzeile und die Angebotstabelle passen auf einen kleinen Bildschirm, und die unlesbaren Texte im dunklen Design sind korrigiert.
- Neuigkeiten: Diese Seite wird jetzt in allen sechs Sprachen angezeigt.
- Serverdateien pro Blech: Sie werden von 1 bis N nummeriert, auch wenn ein Blechformat leer bleibt.

*ES*

- Trabajos pequeños: unas pocas piezas pequeñas en una chapa grande (un rectángulo de 40 × 100 mm con los ajustes de fábrica, por ejemplo) podían detener el cálculo. Ahora se completan.
- Piezas que no caben: una pieza apenas demasiado grande para la chapa, o justo a su medida, ahora se rechaza nombrándola, en lugar de una parada sin explicación. Entonces se rechaza todo el cálculo, aunque las demás piezas quepan: reduce el espaciado, usa una chapa más grande o retira esa pieza y relanza.
- Cálculo fallido: cuando un cálculo falla, o el servidor se niega a iniciarlo (por ejemplo, porque hay otro en curso), el mensaje aparece ahora en pantalla en lugar de quedarse más abajo en la página, y puedes relanzarlo enseguida.
- Cálculo en el dispositivo: la vista en directo se trae a la pantalla en cuanto empieza el cálculo, como ya ocurría en el servidor.
- Última etapa de optimización: si se detiene, tus piezas se entregan igualmente, y una nota en la tarjeta avisa de que la disposición puede usar más material de lo habitual.
- Página de acceso por correo electrónico: ahora se abre en el acceso y ya no en la creación de cuenta.
- Resultado más legible: una sola densidad en todas partes (área de las piezas sobre área de las chapas), la insignia «Completado» solo cuando el cálculo ha acabado de verdad, la longitud de chapa usada durante la búsqueda, opciones con nombres que dicen su sentido y el bloque «Material que planificar» al principio del informe.
- Informe: los dos botones de exportación se llaman «Copiar informe» y «Exportar CSV», y la tabla por chapa se lee en el teléfono.
- Rechazos y fallos: una pieza demasiado grande se señala bajo el botón de cálculo, con el motivo; los mensajes que llegan del servidor se traducen y nombran el archivo.
- Suscripción: la ventana dice qué desbloquea cada plan, que se pide la tarjeta, el importe y la fecha del primer cobro; en la página de planes, una cuenta gratuita puede iniciar la prueba de Unlimited o de Pro sin salir de la página.
- Archivo de corte más fiel: los arcos de las polilíneas antiguas siguen siendo arcos (salían como segmentos rectos); los bloques con escala desigual, en espejo o repetidos (MINSERT) se importan en su sitio; en SVG, las formas ocultas en <defs> ya no se convierten en piezas, <use> es compatible y un ancho en porcentaje conserva la escala correcta.
- Avisos al importar: la aplicación avisa cuando algunos trazos no se cortarán (entidades fuera de toda pieza, espacio papel, textos y cotas) y cuando los arcos de polilínea se colocan como segmentos rectos.
- Archivos pesados o dañados: la importación es más rápida, y un archivo corrupto se rechaza o se ignora con limpieza en lugar de bloquear la pestaña.
- Espaciado mantenido en las curvas: el espaciado pedido se respeta ahora en las curvas reales del archivo de corte, gracias a un pequeño margen (0,12 mm como máximo) añadido para las piezas con curvas. No cambia nada para las piezas de bordes rectos. Una pieza curva ajustada exactamente a la medida de la chapa puede ser rechazada: el mensaje indica el margen.
- Botón «Reducir el espaciado a X mm»: aplica de verdad X, y no ya la mitad.
- Página del proyecto: las piezas y sus cantidades se muestran primero, el botón de cálculo sigue visible y, tras un cálculo en el servidor, la vista central muestra el resultado.
- Teléfono y tema oscuro: la cabecera y la tabla de planes caben en una pantalla pequeña, y se han corregido los textos ilegibles del tema oscuro.
- Novedades: esta página se muestra ahora en los seis idiomas.
- Archivos por chapa del servidor: se numeran de 1 a N incluso cuando un formato de chapa se queda vacío.

## V0.9.11

*FR*

- Projets : vous pouvez en supprimer plusieurs d'un coup. Dans la liste des projets, « Sélectionner » fait apparaître une case devant chaque projet, sauf le projet de démonstration qui ne se supprime jamais, et « Tout sélectionner » coche tous les projets affichés ; après une seule confirmation, ils sont supprimés un par un et quittent la liste au fur et à mesure. Un projet qui ne peut pas être supprimé (un calcul en cours, par exemple) reste coché avec un message, et la suppression des suivants continue. Pendant une recherche, seuls les projets affichés sont supprimés.
- Connexion : créer un compte avec l'adresse d'un compte Google est refusé avec un message clair et un bouton de connexion Google, au lieu d'une erreur générique. Se connecter avec Google sur l'adresse d'un compte à mot de passe reste refusé, mais un message dit maintenant quoi faire, avec un lien « Mot de passe oublié ? ». Réinitialiser son mot de passe confirme aussi l'adresse e-mail.
- Page de connexion par e-mail : un mauvais mot de passe, un compte déjà existant, un compte suspendu ou trop d'essais affichent maintenant le bon message, au lieu d'une erreur générique.
- Projet : à l'ouverture d'un projet qui contient déjà des fichiers, le message rouge « Sélectionnez au moins un fichier à imbriquer » ne s'affiche plus pendant le chargement.

*EN*

- Projects: you can now delete several at once. In the project list, “Select” shows a checkbox next to each project, except the demo project, which can never be deleted, and “Select all” checks every project shown; after a single confirmation, they are deleted one by one and leave the list as they go. A project that cannot be deleted (a nesting is running, for example) stays selected with a message, and the next ones are still deleted. During a search, only the projects shown are deleted.
- Login: creating an account with the address of a Google account is refused with a clear message and a Google login button, instead of a generic error. Logging in with Google using the address of an account with a password is still refused, but a message now says what to do, with a “Forgot password?” link. Resetting your password also confirms your email address.
- Email login page: a wrong password, an account that already exists, a suspended account or too many attempts now show the right message instead of a generic error.
- Project: when you open a project that already contains files, the red message “Select at least one file to nest” no longer shows while it loads.

*PT*

- Projetos: agora você pode excluir vários de uma vez. Na lista de projetos, “Selecionar” mostra uma caixa de seleção ao lado de cada projeto, exceto o projeto de demonstração, que nunca pode ser excluído, e “Selecionar tudo” marca todos os projetos exibidos; após uma única confirmação, eles são excluídos um a um e saem da lista aos poucos. Um projeto que não pode ser excluído (com um cálculo em andamento, por exemplo) continua marcado com uma mensagem, e a exclusão dos seguintes prossegue. Durante uma busca, só os projetos exibidos são excluídos.
- Login: criar uma conta com o endereço de uma conta Google é recusado com uma mensagem clara e um botão de login com o Google, em vez de um erro genérico. Entrar com o Google usando o endereço de uma conta com senha continua recusado, mas agora uma mensagem diz o que fazer, com um link “Esqueceu a senha?”. Redefinir a senha também confirma o endereço de e-mail.
- Página de login por e-mail: senha incorreta, conta já existente, conta suspensa ou tentativas demais agora mostram a mensagem certa em vez de um erro genérico.
- Projeto: ao abrir um projeto que já contém arquivos, a mensagem vermelha “Selecione pelo menos um arquivo para aninhar” não aparece mais durante o carregamento.

*IT*

- Progetti: ora puoi eliminarne diversi in una volta. Nell'elenco dei progetti, «Seleziona» mostra una casella accanto a ogni progetto, tranne il progetto demo, che non si può mai eliminare, e «Seleziona tutto» spunta tutti i progetti visualizzati; dopo un'unica conferma vengono eliminati uno alla volta e lasciano l'elenco man mano. Un progetto che non si può eliminare (per esempio con un calcolo in corso) resta spuntato con un messaggio, e l'eliminazione dei successivi prosegue. Durante una ricerca vengono eliminati solo i progetti visualizzati.
- Accesso: la creazione di un account con l'indirizzo di un account Google viene rifiutata con un messaggio chiaro e un pulsante di accesso con Google, invece di un errore generico. L'accesso con Google usando l'indirizzo di un account con password continua a essere rifiutato, ma ora un messaggio dice cosa fare, con un link «Password dimenticata?». Reimpostare la password conferma anche l'indirizzo email.
- Pagina di accesso via email: una password errata, un account già esistente, un account sospeso o troppi tentativi mostrano ora il messaggio giusto invece di un errore generico.
- Progetto: all'apertura di un progetto che contiene già dei file, il messaggio rosso «Seleziona almeno un file da annidare» non compare più durante il caricamento.

*DE*

- Projekte: Sie können jetzt mehrere auf einmal löschen. In der Projektliste blendet „Auswählen“ neben jedem Projekt ein Kontrollkästchen ein, außer beim Demo-Projekt, das sich nie löschen lässt, und „Alle auswählen“ wählt alle angezeigten Projekte aus; nach einer einzigen Bestätigung werden sie nacheinander gelöscht und verschwinden nach und nach aus der Liste. Ein Projekt, das nicht gelöscht werden kann (zum Beispiel wegen einer laufenden Berechnung), bleibt mit einer Meldung ausgewählt, und das Löschen der folgenden Projekte geht weiter. Während einer Suche werden nur die angezeigten Projekte gelöscht.
- Anmeldung: Ein Konto mit der Adresse eines Google-Kontos zu erstellen wird mit einer klaren Meldung und einer Schaltfläche für die Google-Anmeldung abgelehnt, statt mit einem allgemeinen Fehler. Die Google-Anmeldung mit der Adresse eines Kontos mit Passwort wird weiterhin abgelehnt, aber eine Meldung sagt jetzt, was zu tun ist, mit dem Link „Passwort vergessen?“. Das Zurücksetzen des Passworts bestätigt auch die E-Mail-Adresse.
- Seite für die E-Mail-Anmeldung: Bei einem falschen Passwort, einem bereits vorhandenen Konto, einem gesperrten Konto oder zu vielen Versuchen erscheint jetzt die richtige Meldung statt eines allgemeinen Fehlers.
- Projekt: Beim Öffnen eines Projekts, das bereits Dateien enthält, erscheint die rote Meldung „Wählen Sie mindestens eine Datei zum Verschachteln aus“ während des Ladens nicht mehr.

*ES*

- Proyectos: ahora puedes eliminar varios de una vez. En la lista de proyectos, «Seleccionar» muestra una casilla junto a cada proyecto, salvo el proyecto de demostración, que nunca se puede eliminar, y «Seleccionar todo» marca todos los proyectos mostrados; tras una sola confirmación, se eliminan uno a uno y van saliendo de la lista. Un proyecto que no se puede eliminar (con un cálculo en curso, por ejemplo) sigue marcado con un mensaje, y la eliminación de los siguientes continúa. Durante una búsqueda, solo se eliminan los proyectos mostrados.
- Acceso: crear una cuenta con la dirección de una cuenta de Google se rechaza con un mensaje claro y un botón para entrar con Google, en lugar de un error genérico. Entrar con Google con la dirección de una cuenta con contraseña sigue rechazándose, pero ahora un mensaje indica qué hacer, con un enlace «¿Has olvidado la contraseña?». Restablecer la contraseña también confirma la dirección de correo electrónico.
- Página de acceso por correo electrónico: una contraseña incorrecta, una cuenta ya existente, una cuenta suspendida o demasiados intentos muestran ahora el mensaje correcto en lugar de un error genérico.
- Proyecto: al abrir un proyecto que ya contiene archivos, el mensaje rojo «Selecciona al menos un archivo para anidar» ya no aparece durante la carga.

## V0.9.10

*FR*

- Offre Free : le calcul n'est plus limité à 2 tôles par tâche. Une tâche s'imbrique sur autant de tôles qu'il le faut et vous voyez tout le résultat ; vous téléchargez les 2 premières tôles de chaque tâche (DXF, ZIP, .job), et Unlimited débloque toutes les tôles (essai gratuit de 7 jours pour un premier abonnement). Avant de lancer un calcul de plus de 2 tôles, l'offre Free vous le rappelle. Après le paiement, vous revenez sur votre projet ; les téléchargements se débloquent dès que le paiement est confirmé, sans recharger la page.
- Pièces qui ne tiennent pas sur les tôles déclarées : le bouton ajoute en une fois le nombre de tôles estimé nécessaire et relance le calcul. Le même bouton apparaît dans la fenêtre du résultat refusé ; depuis l'accueil, « Ouvrir le projet » vous ramène aux réglages.
- Abonnement : un compte dont l'adresse e-mail n'est pas encore confirmée reçoit un message clair au lieu d'ouvrir le paiement ; un premier paiement inabouti propose de mettre à jour le moyen de paiement.

*EN*

- Free plan: nesting is no longer limited to 2 sheets per job. A job nests on as many sheets as it needs and you see the whole result; you download the first 2 sheets of each job (DXF, ZIP, .job), and Unlimited unlocks every sheet (7-day free trial for a first subscription). Before you start a nesting of more than 2 sheets, the Free plan reminds you of this. After payment, you come back to your project; downloads unlock as soon as the payment is confirmed, without reloading the page.
- Parts that do not fit on the declared sheets: the button adds the estimated number of sheets in one go and re-runs the nesting. The same button appears in the window of the refused result; from the home page, “Open the project” takes you back to the settings.
- Subscription: an account whose email address is not yet confirmed now gets a clear message instead of opening the payment; a first payment that did not complete offers to update the payment method.

*PT*

- Plano Free: o cálculo deixa de ser limitado a 2 chapas por trabalho. Um trabalho é aninhado em quantas chapas forem necessárias e você vê o resultado completo; você baixa as 2 primeiras chapas de cada trabalho (DXF, ZIP, .job), e o Unlimited libera todas as chapas (avaliação gratuita de 7 dias para uma primeira assinatura). Antes de iniciar um cálculo com mais de 2 chapas, o plano Free avisa você. Após o pagamento, você volta ao seu projeto; os downloads são liberados assim que o pagamento é confirmado, sem recarregar a página.
- Peças que não cabem nas chapas declaradas: o botão adiciona de uma vez o número de chapas estimado como necessário e reinicia o cálculo. O mesmo botão aparece na janela do resultado recusado; a partir da página inicial, “Abrir o projeto” leva você de volta às configurações.
- Assinatura: uma conta cujo endereço de e-mail ainda não foi confirmado recebe agora uma mensagem clara em vez de abrir o pagamento; um primeiro pagamento não concluído propõe atualizar a forma de pagamento.

*IT*

- Piano Free: il calcolo non è più limitato a 2 lamiere per lavoro. Un lavoro viene annidato su tutte le lamiere necessarie e vedi l'intero risultato; scarichi le prime 2 lamiere di ogni lavoro (DXF, ZIP, .job), e Unlimited sblocca tutte le lamiere (prova gratuita di 7 giorni per un primo abbonamento). Prima di avviare un calcolo di oltre 2 lamiere, il piano Free te lo ricorda. Dopo il pagamento torni al tuo progetto; i download si sbloccano non appena il pagamento è confermato, senza ricaricare la pagina.
- Pezzi che non stanno sulle lamiere dichiarate: il pulsante aggiunge in una volta il numero di lamiere stimato necessario e rilancia il calcolo. Lo stesso pulsante compare nella finestra del risultato rifiutato; dalla pagina iniziale, «Apri il progetto» ti riporta alle impostazioni.
- Abbonamento: un account il cui indirizzo email non è ancora confermato riceve ora un messaggio chiaro invece di aprire il pagamento; un primo pagamento non andato a buon fine propone di aggiornare il metodo di pagamento.

*DE*

- Free-Plan: Die Berechnung ist nicht mehr auf 2 Bleche pro Auftrag begrenzt. Ein Auftrag wird auf so vielen Blechen verschachtelt, wie nötig, und Sie sehen das gesamte Ergebnis; Sie laden die ersten 2 Bleche jedes Auftrags herunter (DXF, ZIP, .job), und Unlimited schaltet alle Bleche frei (kostenlose 7-Tage-Testphase bei einem ersten Abonnement). Bevor Sie eine Berechnung mit mehr als 2 Blechen starten, weist der Free-Plan Sie darauf hin. Nach der Zahlung kehren Sie zu Ihrem Projekt zurück; die Downloads werden freigeschaltet, sobald die Zahlung bestätigt ist, ohne die Seite neu zu laden.
- Teile, die nicht auf die angegebenen Bleche passen: Die Schaltfläche fügt auf einmal die geschätzt benötigte Anzahl Bleche hinzu und startet die Berechnung neu. Dieselbe Schaltfläche erscheint im Fenster des abgelehnten Ergebnisses; von der Startseite führt „Projekt öffnen“ Sie zu den Einstellungen zurück.
- Abonnement: Ein Konto, dessen E-Mail-Adresse noch nicht bestätigt ist, erhält jetzt eine klare Meldung, statt die Zahlung zu öffnen; eine nicht abgeschlossene erste Zahlung bietet an, die Zahlungsmethode zu aktualisieren.

*ES*

- Plan Free: el cálculo ya no está limitado a 2 chapas por trabajo. Un trabajo se anida en tantas chapas como haga falta y ves todo el resultado; descargas las 2 primeras chapas de cada trabajo (DXF, ZIP, .job), y Unlimited desbloquea todas las chapas (prueba gratuita de 7 días para una primera suscripción). Antes de lanzar un cálculo de más de 2 chapas, el plan Free te lo recuerda. Tras el pago vuelves a tu proyecto; las descargas se desbloquean en cuanto se confirma el pago, sin recargar la página.
- Piezas que no caben en las chapas declaradas: el botón añade de una vez el número de chapas estimado como necesario y vuelve a lanzar el cálculo. El mismo botón aparece en la ventana del resultado rechazado; desde la página de inicio, «Abrir el proyecto» te devuelve a los ajustes.
- Suscripción: una cuenta cuya dirección de correo electrónico aún no está confirmada recibe ahora un mensaje claro en lugar de abrir el pago; un primer pago no completado propone actualizar el método de pago.

## V0.9.9

*FR*

- Import : quand un fichier DWG ne peut pas être importé, la fiche du fichier en donne désormais la raison (version d'AutoCAD trop récente, fichier illisible, conversion trop longue…) et la marche à suivre, au lieu d'un simple « Échec de l'import ».
- Résultats : après 24 heures, un résultat calculé sur nos serveurs s'affiche bien comme expiré, sans boutons de téléchargement qui ne mènent plus à rien. Télécharger les tôles d'un gros résultat une à une ne bloque plus au bout d'une trentaine de fichiers, et une archive ZIP n'est plus jamais livrée incomplète : en cas de problème, le téléchargement échoue clairement.
- Fichiers .job SheetCam : la vue agrandie occupe toute la hauteur de l'écran.
- Abonnement : après une résiliation, la date de fin de l'abonnement s'affiche correctement.
- Sécurité et vie privée : vous restez connecté tant que vous utilisez l'application ; une session inutilisée pendant 90 jours expire. La suppression d'un compte efface désormais toutes ses données, y compris l'inscription à la newsletter, et les journaux techniques ne contiennent plus aucune adresse e-mail.

*EN*

- When a DWG file cannot be imported, its file card now gives the reason (AutoCAD version too recent, unreadable file, conversion taking too long…) and what to do next, instead of a simple "Import failed".
- Results: after 24 hours, a result calculated on our servers now correctly shows as expired, with no download buttons leading nowhere. Downloading the sheets of a large result one by one no longer stalls after about thirty files, and a ZIP archive is never delivered incomplete any more: if something goes wrong, the download fails clearly.
- SheetCam .job files: the enlarged view now fills the full height of the screen.
- Subscription: after a cancellation, the subscription end date is now displayed correctly.
- Security and privacy: you stay signed in as long as you use the application; a session unused for 90 days expires. Deleting an account now erases all its data, including its newsletter subscription, and technical logs no longer contain any email address.

*PT*

- Quando um arquivo DWG não pode ser importado, a ficha do arquivo agora informa o motivo (versão do AutoCAD muito recente, arquivo ilegível, conversão demorada demais…) e o que fazer, em vez de apenas "Falha na importação".
- Resultados: após 24 horas, um resultado calculado em nossos servidores agora aparece corretamente como expirado, sem botões de download que não levam a lugar nenhum. Baixar as chapas de um resultado grande uma a uma não trava mais após cerca de trinta arquivos, e um arquivo ZIP nunca mais é entregue incompleto: se algo der errado, o download falha de forma clara.
- Arquivos .job do SheetCam: a visualização ampliada ocupa toda a altura da tela.
- Assinatura: após um cancelamento, a data de término da assinatura agora é exibida corretamente.
- Segurança e privacidade: você permanece conectado enquanto usa o aplicativo; uma sessão sem uso por 90 dias expira. A exclusão de uma conta agora apaga todos os seus dados, inclusive a inscrição na newsletter, e os registros técnicos não contêm mais nenhum endereço de e-mail.

*IT*

- Quando un file DWG non può essere importato, la sua scheda ora indica il motivo (versione di AutoCAD troppo recente, file illeggibile, conversione troppo lunga…) e come procedere, invece di un semplice «Importazione non riuscita».
- Risultati: dopo 24 ore, un risultato calcolato sui nostri server viene correttamente mostrato come scaduto, senza pulsanti di download che non portano più da nessuna parte. Scaricare le lamiere di un risultato grande una per una non si blocca più dopo una trentina di file, e un archivio ZIP non viene più consegnato incompleto: in caso di problema, il download fallisce in modo chiaro.
- File .job di SheetCam: la vista ingrandita occupa tutta l'altezza dello schermo.
- Abbonamento: dopo una disdetta, la data di fine dell'abbonamento ora viene mostrata correttamente.
- Sicurezza e privacy: resti connesso finché usi l'applicazione; una sessione inutilizzata per 90 giorni scade. L'eliminazione di un account ora cancella tutti i suoi dati, compresa l'iscrizione alla newsletter, e i log tecnici non contengono più alcun indirizzo email.

*DE*

- Wenn eine DWG-Datei nicht importiert werden kann, nennt ihre Dateikarte jetzt den Grund (AutoCAD-Version zu neu, Datei nicht lesbar, Konvertierung dauert zu lange …) und das weitere Vorgehen, statt nur „Import fehlgeschlagen“ anzuzeigen.
- Ergebnisse: Nach 24 Stunden wird ein auf unseren Servern berechnetes Ergebnis jetzt korrekt als abgelaufen angezeigt, ohne Download-Schaltflächen, die nirgendwohin mehr führen. Das einzelne Herunterladen der Bleche eines großen Ergebnisses bleibt nicht mehr nach etwa dreißig Dateien hängen, und ein ZIP-Archiv wird nie mehr unvollständig geliefert: Tritt ein Problem auf, bricht der Download klar sichtbar ab.
- SheetCam-.job-Dateien: Die vergrößerte Ansicht nutzt die gesamte Bildschirmhöhe.
- Abonnement: Nach einer Kündigung wird das Enddatum des Abonnements jetzt korrekt angezeigt.
- Sicherheit und Datenschutz: Sie bleiben angemeldet, solange Sie die Anwendung nutzen; eine 90 Tage lang ungenutzte Sitzung läuft ab. Das Löschen eines Kontos entfernt jetzt alle seine Daten, einschließlich der Newsletter-Anmeldung, und die technischen Protokolle enthalten keine E-Mail-Adresse mehr.

*ES*

- Cuando un archivo DWG no se puede importar, su ficha ahora indica el motivo (versión de AutoCAD demasiado reciente, archivo ilegible, conversión demasiado larga…) y qué hacer, en lugar de un simple «Error al importar».
- Resultados: tras 24 horas, un resultado calculado en nuestros servidores ahora aparece correctamente como caducado, sin botones de descarga que ya no lleven a ninguna parte. Descargar las chapas de un resultado grande una a una ya no se bloquea tras unos treinta archivos, y un archivo ZIP ya nunca llega incompleto: si algo falla, la descarga se interrumpe de forma clara.
- Archivos .job de SheetCam: la vista ampliada ocupa toda la altura de la pantalla.
- Suscripción: tras una cancelación, la fecha de fin de la suscripción ahora se muestra correctamente.
- Seguridad y privacidad: sigues conectado mientras uses la aplicación; una sesión sin uso durante 90 días caduca. Al eliminar una cuenta se borran ahora todos sus datos, incluida la suscripción al newsletter, y los registros técnicos ya no contienen ninguna dirección de correo electrónico.

## V0.9.8

*FR*

- Le menu de l'application parle votre langue : les liens Fonctionnalités, Comment ça marche et FAQ pointent vers le site dans votre langue, un lien Documentation apparaît dans le menu et à côté d'Espace, et l'en-tête occupe toute la largeur de l'écran et s'adapte à la place disponible — menu complet quand tout tient, menu replié sinon — jamais un libellé coupé ni hors de l'écran. La promesse de notifications par e-mail est retirée (elle n'a jamais fonctionné), ainsi que les crédits et la mention « layouts plus denses » du plan Pro : Pro livre le même résultat plus tôt, pas un autre.
- Sécurité : les journaux techniques de l'application ne conservent plus le contenu des échanges et sont effacés au bout de 14 jours.
- Facturation : les abonnés gèrent leur facturation (carte de paiement, factures, résiliation) depuis leur profil ; un problème de paiement est désormais signalé clairement, avec un bouton pour mettre à jour la carte. L'essai gratuit de 7 jours n'est proposé qu'une fois par compte. Le passage de Unlimited à Pro modifie désormais l'abonnement en cours au lieu d'en créer un second.
- Échecs : lorsqu'un calcul échoue, la carte de résultat indique désormais la raison. Un calcul interrompu dans le navigateur ne laisse plus la tâche bloquée : il est clos et le calcul est remboursé.
- Mentions légales : pages légales corrigées — hébergeur (Hetzner, Allemagne, derrière Cloudflare), licence du code (PolyForm Noncommercial ; les parties héritées de nest2d restent sous MIT), liste des sous-traitants, date de révision fixée, packs de crédits retirés.

*EN*

- The app menu now speaks your language: the Features, How It Works and FAQ links point to the site in your language, a Documentation link appears in the menu and next to Workspace, and the header spans the full width of the screen and adapts to the available space — full menu when everything fits, collapsed menu otherwise — never a label wrapped or off-screen. The email notification promise is removed (it never worked), along with credits and the Pro "denser layouts" claim: Pro delivers the same result sooner, not a different one.
- The application's technical logs no longer keep the content of exchanges and are erased after 14 days.
- Subscribers can manage their billing (payment card, invoices, cancellation) from their profile; a payment problem is now clearly shown with a button to update the card. The 7-day free trial is offered once per account. Upgrading from Unlimited to Pro now changes the current subscription instead of creating a second one.
- When a nesting fails, the result card now says why. A computation interrupted in the browser no longer leaves the job stuck: it is closed and the nesting is refunded.
- Legal pages corrected: hosting provider (Hetzner, Germany, behind Cloudflare), code licence (PolyForm Noncommercial; parts inherited from nest2d remain MIT), list of sub-processors, fixed revision date, credit packs removed.

*PT*

- O menu da aplicação agora fala seu idioma: os links Recursos, Como funciona e FAQ apontam para o site no seu idioma, um link Documentação aparece no menu e ao lado de Meu espaço, e o cabeçalho ocupa toda a largura da tela e se adapta ao espaço disponível — menu completo quando tudo cabe, menu recolhido caso contrário — nunca um rótulo quebrado ou fora da tela. A promessa de notificações por e-mail foi retirada (nunca funcionou), junto com os créditos e a menção "arranjos mais densos" do Pro: o Pro entrega o mesmo resultado mais cedo, não outro.
- Os registros técnicos da aplicação não guardam mais o conteúdo das trocas e são apagados após 14 dias.
- Os assinantes podem gerenciar a cobrança (cartão de pagamento, faturas, cancelamento) pelo perfil; um problema de pagamento agora aparece com clareza, com um botão para atualizar o cartão. O teste gratuito de 7 dias é oferecido uma única vez por conta. Migrar do Unlimited para o Pro agora altera a assinatura atual em vez de criar uma segunda.
- Quando um cálculo falha, o cartão de resultado agora informa o motivo. Um cálculo interrompido no navegador não deixa mais a tarefa travada: ela é encerrada e o cálculo é reembolsado.
- Páginas legais corrigidas: provedor de hospedagem (Hetzner, Alemanha, atrás da Cloudflare), licença do código (PolyForm Noncommercial; partes herdadas do nest2d continuam sob MIT), lista de subprocessadores, data de revisão fixada, pacotes de créditos removidos.

*IT*

- Il menu dell'applicazione ora parla la tua lingua: i link Funzioni, Come funziona e FAQ puntano al sito nella tua lingua, un link Documentazione appare nel menu e accanto a Area di lavoro, e l'intestazione occupa tutta la larghezza dello schermo e si adatta allo spazio disponibile — menu completo quando tutto sta, menu richiuso altrimenti — mai un'etichetta spezzata o fuori dallo schermo. La promessa di notifiche via email è stata ritirata (non ha mai funzionato), insieme ai crediti e alla menzione "disposizioni più dense" del Pro: il Pro consegna lo stesso risultato prima, non un altro.
- I log tecnici dell'applicazione non conservano più il contenuto degli scambi e vengono cancellati dopo 14 giorni.
- Gli abbonati possono gestire la fatturazione (carta di pagamento, fatture, disdetta) dal proprio profilo; un problema di pagamento è ora segnalato chiaramente, con un pulsante per aggiornare la carta. La prova gratuita di 7 giorni è offerta una sola volta per account. Il passaggio da Unlimited a Pro ora modifica l'abbonamento in corso invece di crearne un secondo.
- Quando un calcolo fallisce, la scheda del risultato ora spiega il motivo. Un calcolo interrotto nel browser non lascia più il lavoro bloccato: viene chiuso e il calcolo viene rimborsato.
- Pagine legali corrette: fornitore di hosting (Hetzner, Germania, dietro Cloudflare), licenza del codice (PolyForm Noncommercial; le parti ereditate da nest2d restano MIT), elenco dei sub-responsabili, data di revisione fissata, pacchetti di crediti rimossi.

*DE*

- Das Anwendungsmenü spricht jetzt Ihre Sprache: die Links Funktionen, So funktioniert es und FAQ zeigen auf die Website in Ihrer Sprache, ein Dokumentations-Link erscheint im Menü und neben Arbeitsbereich, und die Kopfzeile nutzt die gesamte Bildschirmbreite und passt sich dem verfügbaren Platz an — volles Menü, wenn alles hineinpasst, sonst eingeklapptes Menü — nie eine Beschriftung umbrochen oder außerhalb des Bildschirms. Die E-Mail-Benachrichtigungs-Zusage wurde zurückgezogen (sie funktionierte nie), ebenso wie Credits und die "dichteren Layouts"-Aussage von Pro: Pro liefert dasselbe Ergebnis früher, kein anderes.
- Die technischen Protokolle der Anwendung speichern keine Inhalte von Übertragungen mehr und werden nach 14 Tagen gelöscht.
- Abonnenten können ihre Abrechnung (Zahlungskarte, Rechnungen, Kündigung) über ihr Profil verwalten; ein Zahlungsproblem wird jetzt deutlich angezeigt, mit einer Schaltfläche zum Aktualisieren der Karte. Die 7-tägige kostenlose Testphase wird pro Konto nur einmal angeboten. Der Wechsel von Unlimited zu Pro ändert jetzt das laufende Abonnement, statt ein zweites zu erstellen.
- Wenn eine Berechnung fehlschlägt, nennt die Ergebniskarte jetzt den Grund. Eine im Browser unterbrochene Berechnung bleibt nicht mehr hängen: Sie wird abgeschlossen und die Berechnung wird erstattet.
- Rechtliche Seiten korrigiert: Hosting-Anbieter (Hetzner, Deutschland, hinter Cloudflare), Lizenz des Codes (PolyForm Noncommercial; von nest2d übernommene Teile bleiben MIT), Liste der Unterauftragsverarbeiter, festes Revisionsdatum, Credit-Pakete entfernt.

*ES*

- El menú de la aplicación ahora habla tu idioma: los enlaces Funciones, Cómo funciona y FAQ apuntan al sitio en tu idioma, un enlace Documentación aparece en el menú y junto a Área de trabajo, y la cabecera ocupa todo el ancho de la pantalla y se adapta al espacio disponible — menú completo cuando todo cabe, menú plegado en caso contrario — nunca una etiqueta cortada ni fuera de la pantalla. La promesa de notificaciones por correo electrónico fue retirada (nunca funcionó), junto con los créditos y la mención "disposiciones más densas" de Pro: Pro entrega el mismo resultado antes, no otro.
- Los registros técnicos de la aplicación ya no guardan el contenido de los intercambios y se borran tras 14 días.
- Los suscriptores pueden gestionar su facturación (tarjeta de pago, facturas, cancelación) desde su perfil; un problema de pago se muestra ahora claramente, con un botón para actualizar la tarjeta. La prueba gratuita de 7 días se ofrece una sola vez por cuenta. Pasar de Unlimited a Pro ahora cambia la suscripción actual en lugar de crear una segunda.
- Cuando un cálculo falla, la tarjeta de resultado ahora indica el motivo. Un cálculo interrumpido en el navegador ya no deja la tarea bloqueada: se cierra y el cálculo se reembolsa.
- Páginas legales corregidas: proveedor de alojamiento (Hetzner, Alemania, detrás de Cloudflare), licencia del código (PolyForm Noncommercial; las partes heredadas de nest2d siguen bajo MIT), lista de subencargados, fecha de revisión fijada, paquetes de créditos eliminados.

## V0.9.7

*FR*

- L'onglet et le pied de page parlent la langue choisie : le titre du navigateur suit l'anglais, le français, le portugais, l'italien, l'allemand ou l'espagnol, et les liens du pied de page sont traduits (les pages légales restent en français et en anglais). Le portugais est déclaré brésilien comme sur le site.

*EN*

- The browser tab and the public footer now speak the chosen language: the page title follows English, French, Portuguese, Italian, German or Spanish, and the footer links are translated (the legal pages stay in French and English). Portuguese is declared Brazilian, matching the website.

*PT*

- A aba do navegador e o rodapé público agora falam o idioma escolhido: o título da página segue inglês, francês, português, italiano, alemão ou espanhol, e os links do rodapé estão traduzidos (as páginas legais continuam em francês e inglês). O português é declarado brasileiro, como no site.

*IT*

- La scheda del browser e il piè di pagina pubblico ora parlano la lingua scelta: il titolo della pagina segue inglese, francese, portoghese, italiano, tedesco o spagnolo, e i link del piè di pagina sono tradotti (le pagine legali restano in francese e inglese). Il portoghese è dichiarato brasiliano, come sul sito.

*DE*

- Der Browser-Tab und die öffentliche Fußzeile sprechen jetzt die gewählte Sprache: der Seitentitel folgt Englisch, Französisch, Portugiesisch, Italienisch, Deutsch oder Spanisch, und die Fußzeilen-Links sind übersetzt (die Rechtsseiten bleiben Französisch und Englisch). Portugiesisch wird als brasilianisch deklariert, wie auf der Website.

*ES*

- La pestaña del navegador y el pie de página público ahora hablan el idioma elegido: el título de la página sigue inglés, francés, portugués, italiano, alemán o español, y los enlaces del pie de página están traducidos (las páginas legales siguen en francés e inglés). El portugués se declara brasileño, como en el sitio.

## V0.9.6

*FR*

- NestorCut parle espagnol : interface, site et documentation entièrement
  traduits. La langue de votre navigateur est reconnue dès la première
  visite, et le menu de langues offre Español à côté de English, Français,
  Português, Deutsch et Italiano. Au passage, les dates suivent la langue
  de l'application partout — un utilisateur portugais, italien ou allemand
  lisait des dates anglaises.

*EN*

- NestorCut now speaks Spanish: interface, website and documentation
  fully translated. Your browser language is detected on your first
  visit, and the language menu offers Español alongside English,
  Français, Português, Deutsch and Italiano. Along the way, dates now
  follow the app language everywhere — Portuguese, Italian and German
  users were reading English dates.

*PT*

- O NestorCut agora fala espanhol: interface, site e documentação
  totalmente traduzidos. O idioma do seu navegador é detectado na
  primeira visita, e o menu de idiomas oferece Español junto de
  English, Français, Português, Deutsch e Italiano. De passagem, as
  datas seguem o idioma do aplicativo em todos os lugares — um usuário
  português, italiano ou alemão lia datas em inglês.

*IT*

- NestorCut ora parla spagnolo: interfaccia, sito e documentazione
  completamente tradotti. La lingua del tuo browser viene riconosciuta
  dalla prima visita, e il menu delle lingue offre Español accanto a
  English, Français, Português, Deutsch e Italiano. Al passaggio, le
  date seguono la lingua dell'app ovunque — un utente portoghese,
  italiano o tedesco leggeva date in inglese.

*DE*

- NestorCut spricht jetzt Spanisch: Oberfläche, Website und
  Dokumentation vollständig übersetzt. Die Sprache Ihres Browsers wird
  beim ersten Besuch erkannt, und das Sprachmenü bietet Español neben
  English, Français, Português, Deutsch und Italiano. Nebenbei folgen
  die Datierungen jetzt überall der App-Sprache — ein portugiesischer,
  italienischer oder deutscher Benutzer las englische Datierungen.

*ES*

- NestorCut habla español: interfaz, sitio y documentación totalmente
  traducidos. El idioma de tu navegador se detecta en la primera
  visita, y el menú de idiomas ofrece Español junto a English,
  Français, Português, Deutsch e Italiano. De paso, las fechas siguen
  el idioma de la aplicación en todas partes — un usuario portugués,
  italiano o alemán leía fechas en inglés.

## V0.9.5

*FR*

- NestorCut parle allemand : interface, site et documentation entièrement
  traduits. La langue de votre navigateur est reconnue dès la première
  visite, et le menu de langues offre Deutsch à côté de English,
  Français, Português et Italiano. Au passage, les balises de langue du
  site sont harmonisées et la page d'accueil de chaque langue désigne
  l'anglais comme référence.

*EN*

- NestorCut now speaks German: interface, website and documentation
  fully translated. Your browser language is detected on your first
  visit, and the language menu offers Deutsch alongside English,
  Français, Português and Italiano. Along the way, the site's language
  tags are harmonized and every language's home page now points to
  English as the default.

*PT*

- O NestorCut agora fala alemão: interface, site e documentação
  totalmente traduzidos. O idioma do seu navegador é detectado na
  primeira visita, e o menu de idiomas oferece Deutsch junto de
  English, Français, Português e Italiano. De passagem, as balizas de
  idioma do site foram harmonizadas e a página inicial de cada idioma
  aponta o inglês como referência.

*IT*

- NestorCut ora parla tedesco: interfaccia, sito e documentazione
  completamente tradotti. La lingua del tuo browser viene riconosciuta
  dalla prima visita, e il menu delle lingue offre Deutsch accanto a
  English, Français, Português e Italiano. Al passaggio, i tag lingua
  del sito sono stati armonizzati e la home di ogni lingua indica
  l'inglese come riferimento.

*DE*

- NestorCut spricht jetzt Deutsch: Oberfläche, Website und
  Dokumentation vollständig übersetzt. Die Sprache Ihres Browsers wird
  beim ersten Besuch erkannt, und das Sprachmenü bietet Deutsch neben
  English, Français, Português und Italiano. Nebenbei sind die
  Sprach-Tags der Website harmonisiert, und die Startseite jeder
  Sprache nennt das Englische als Referenz.

*ES*

- NestorCut ya habla alemán: interfaz, sitio web y documentación
  traducidos por completo. El idioma de tu navegador se detecta desde la
  primera visita, y el menú de idiomas ofrece Deutsch junto a English,
  Français, Português e Italiano. De paso, las etiquetas de idioma del
  sitio se han armonizado y la página de inicio de cada idioma remite al
  inglés como idioma por defecto.

## V0.9.4

*FR*

- NestorCut parle italien : interface, site et documentation entièrement
  traduits. La langue de votre navigateur est reconnue dès la première
  visite, et le menu de langues offre Italiano à côté de English,
  Français et Português. Au passage, les longueurs suivent la langue :
  un utilisateur français lit désormais « 1040,4 mm » avec sa virgule.

*EN*

- NestorCut now speaks Italian: interface, website and documentation
  fully translated. Your browser language is detected on your first
  visit, and the language menu offers Italiano alongside English,
  Français and Português. Along the way, lengths now follow the
  language: a French user now reads "1040,4 mm" with the proper comma.

*PT*

- O NestorCut agora fala italiano: interface, site e documentação
  totalmente traduzidos. O idioma do seu navegador é detectado na
  primeira visita, e o menu de idiomas oferece Italiano junto de
  English, Français e Português. De passagem, os comprimentos seguem o
  idioma: um usuário francês agora lê « 1040,4 mm » com sua vírgula.

*IT*

- NestorCut ora parla italiano: interfaccia, sito e documentazione
  completamente tradotti. La lingua del tuo browser viene riconosciuta
  dalla prima visita, e il menu delle lingue offre Italiano accanto a
  English, Français e Português. Al passaggio, le lunghezze seguono la
  lingua: un utente francese ora legge « 1040,4 mm » con la sua virgola.

*DE*

- NestorCut spricht jetzt Italienisch: Oberfläche, Website und
  Dokumentation sind vollständig übersetzt. Die Sprache Ihres Browsers
  wird schon beim ersten Besuch erkannt, und das Sprachmenü bietet
  Italiano neben English, Français und Português an. Nebenbei richten
  sich Längenangaben jetzt nach der Sprache: Ein französischer Nutzer
  liest nun „1040,4 mm“ mit dem passenden Komma.

*ES*

- NestorCut ahora habla italiano: interfaz, sitio web y documentación
  totalmente traducidos. El idioma de tu navegador se detecta en la
  primera visita, y el menú de idiomas ofrece Italiano junto a English,
  Français y Português. De paso, las longitudes siguen el idioma: un
  usuario francés lee ahora «1040,4 mm» con su coma.

## V0.9.3

*FR*

- NestorCut parle portugais du Brésil : interface, site et
  documentation entièrement traduits. La langue de votre navigateur est
  reconnue dès la première visite, et le menu de langues offre
  Português à côté de English et Français.

*EN*

- NestorCut now speaks Brazilian Portuguese: interface, website and
  documentation fully translated. Your browser language is detected on
  your first visit, and the language menu offers Português alongside
  English and French.

*PT*

- O NestorCut agora fala português do Brasil: interface, site e
  documentação totalmente traduzidos. O idioma do seu navegador é
  detectado na primeira visita, e o menu de idiomas oferece Português
  junto de English e Français.

*IT*

- NestorCut ora parla portoghese brasiliano: interfaccia, sito e
  documentazione completamente tradotti. La lingua del tuo browser viene
  riconosciuta dalla prima visita, e il menu delle lingue offre
  Português accanto a English e Français.

*DE*

- NestorCut spricht jetzt brasilianisches Portugiesisch: Oberfläche,
  Website und Dokumentation sind vollständig übersetzt. Die Sprache
  Ihres Browsers wird schon beim ersten Besuch erkannt, und das
  Sprachmenü bietet Português neben English und Français an.

*ES*

- NestorCut ahora habla portugués de Brasil: interfaz, sitio web y
  documentación totalmente traducidos. El idioma de tu navegador se
  detecta en la primera visita, y el menú de idiomas ofrece Português
  junto a English y Français.

## V0.9.2

*FR*

- Un « ? » près de chaque réglage et du résultat ouvre le guide au bon
  endroit, dans votre langue : tôles, espacement, rotations, sens,
  options, propositions, chute, badges, téléchargements.

*EN*

- A “?” next to each setting and on the result opens the guide at the
  right place, in your language: sheets, spacing, rotations,
  directions, options, proposals, offcut, badges, downloads.

*PT*

- Um "?" ao lado de cada configuração e do resultado abre o guia no
  lugar certo, no seu idioma: chapas, espaçamento, rotações, direções,
  opções, propostas, retalho, selos, downloads.

*IT*

- Un «?» accanto a ogni impostazione e al risultato apre la guida nel
  punto giusto, nella tua lingua: lamiere, distanza, rotazioni,
  direzioni, opzioni, proposte, ritaglio, badge, download.

*DE*

- Ein „?“ neben jeder Einstellung und beim Ergebnis öffnet das Handbuch
  an der passenden Stelle, in Ihrer Sprache: Bleche, Abstand, Drehungen,
  Richtungen, Optionen, Vorschläge, Restblech, Badges, Downloads.

*ES*

- Una «?» junto a cada ajuste y al resultado abre la guía en el lugar
  adecuado, en tu idioma: chapas, separación, rotaciones, direcciones,
  opciones, propuestas, sobrante, insignias, descargas.

## V0.9.1

*FR*

- La langue de votre navigateur est reconnue dès la première visite : la
  page arrive dans votre langue, sans éclair ni réglage préalable. Le
  bouton EN/FR devient un menu de langues — chaque langue y porte son
  propre nom.

*EN*

- Your browser language is recognized on your very first visit: the page
  arrives in your language, with no flash and no prior setting. The
  EN/FR button becomes a language menu — each language shown under its
  own name.

*PT*

- O idioma do seu navegador é reconhecido já na primeira visita: a página
  chega no seu idioma, sem piscar e sem configuração prévia. O botão
  EN/FR virou um menu de idiomas — cada idioma aparece com o próprio nome.

*IT*

- La lingua del tuo browser viene riconosciuta fin dalla prima visita: la
  pagina arriva nella tua lingua, senza sfarfallio e senza impostazioni
  preliminari. Il pulsante EN/FR diventa un menu delle lingue — ogni
  lingua è mostrata con il proprio nome.

*DE*

- Die Sprache Ihres Browsers wird schon beim allerersten Besuch erkannt:
  Die Seite erscheint in Ihrer Sprache, ohne Aufblitzen und ohne
  vorherige Einstellung. Aus der Schaltfläche EN/FR wird ein Sprachmenü
  — jede Sprache steht unter ihrem eigenen Namen.

*ES*

- El idioma de tu navegador se reconoce desde la primera visita: la
  página llega en tu idioma, sin parpadeo y sin ajuste previo. El botón
  EN/FR pasa a ser un menú de idiomas — cada idioma aparece con su
  propio nombre.

## V0.9

*FR*

- Vous déposez un fichier de travail SheetCam (`.job`) seul, sans ses DXF :
  la géométrie, la tôle, le kerf, les quantités et vos points de départ
  sont lus dans le fichier, et le nesting rend **un `.job` par tôle**
  prêt à rouvrir dans SheetCam. Le bouton de téléchargement `.job` est
  devenu l'action principale du résultat.
- Un dessin présent plusieurs fois dans un même `.job` (par exemple
  quatre exemplaires) donne **quatre pièces libres**, regroupées sous une
  seule carte dépliable — chacune garde le point de départ que vous avez
  placé, à l'octet près.
- Les amorces d'entrée et de sortie se voient **avant** le calcul (aperçu
  de la fiche, vue agrandie) et **pendant** (vue en direct), avec le
  point de perçage ; la place gardée pour l'amorce est exactement celle
  que vous voyez.
- Déposez tous vos fichiers d'un coup — même plus de vingt : l'envoi
  se fait par lots automatiques, et un fichier refusé est toujours nommé.
- Une pièce seule sur une grande tôle se neste désormais (elle passait
  en erreur si elle était petite devant la tôle).

*EN*

- Drop a SheetCam job file (`.job`) on its own, without its DXFs: the
  geometry, the sheet, the kerf, the quantities and your start points are
  read from the file, and nesting returns **one `.job` per sheet** ready
  to reopen in SheetCam. The `.job` download is now the primary action.
- A drawing placed several times in the same `.job` (four copies, say)
  yields **four free parts** grouped under one expandable card — each
  keeps the start point you placed, byte for byte.
- Lead-in and lead-out paths are visible **before** the run (card
  preview, enlarged view) and **during** it (live view), with the pierce
  point; the room kept for the lead is exactly what you see.
- Drop all your files at once — even more than twenty: uploads are sent
  in automatic batches, and a rejected file is always named.
- A single small part on a large sheet now nests (it used to fail when
  tiny compared to the sheet).

*PT*

- Você solta um arquivo de trabalho do SheetCam (`.job`) sozinho, sem os
  DXFs: a geometria, a chapa, o kerf, as quantidades e seus pontos de
  partida são lidos do arquivo, e o nesting devolve **um `.job` por
  chapa**, pronto para reabrir no SheetCam. O botão de download do `.job`
  agora é a ação principal do resultado.
- Um desenho presente várias vezes no mesmo `.job` (quatro cópias, por
  exemplo) gera **quatro peças livres**, agrupadas em um único cartão
  expansível — cada uma mantém o ponto de partida que você posicionou, byte
  por byte.
- As entradas e saídas de corte aparecem **antes** do cálculo (prévia da
  ficha, visualização ampliada) e **durante** ele (visualização ao vivo),
  com o ponto de perfuração; o espaço reservado para a entrada de corte é
  exatamente o que você vê.
- Solte todos os seus arquivos de uma vez — mesmo mais de vinte: o envio
  é feito em lotes automáticos, e um arquivo recusado sempre é nomeado.
- Uma peça pequena sozinha em uma chapa grande agora entra no nesting
  (antes dava erro quando era minúscula diante da chapa).

*IT*

- Carica da solo un file di lavoro SheetCam (`.job`), senza i suoi DXF:
  la geometria, la lamiera, il kerf, le quantità e i tuoi punti di
  partenza vengono letti dal file, e il nesting restituisce **un `.job`
  per lamiera**, pronto da riaprire in SheetCam. Il download del `.job`
  è ora l'azione principale.
- Un disegno presente più volte nello stesso `.job` (per esempio quattro
  copie) dà **quattro pezzi liberi**, raggruppati sotto un'unica scheda
  espandibile — ognuno conserva il punto di partenza che hai posizionato,
  byte per byte.
- Le entrate e le uscite di taglio si vedono **prima** del calcolo
  (anteprima della scheda, visualizzazione ingrandita) e **durante**
  (visualizzazione in diretta), con il punto di sfondamento; lo spazio
  riservato all'entrata di taglio è esattamente quello che vedi.
- Carica tutti i tuoi file in una volta sola — anche più di venti:
  l'invio avviene a lotti automatici, e un file rifiutato viene sempre
  nominato.
- Un pezzo singolo su una lamiera grande ora viene annidato (prima
  andava in errore se era piccolo rispetto alla lamiera).

*DE*

- Sie legen eine SheetCam-Auftragsdatei (`.job`) allein ab, ohne ihre
  DXF-Dateien: Geometrie, Blech, Kerf, Stückzahlen und Ihre Startpunkte
  werden aus der Datei gelesen, und das Nesting liefert **eine `.job`
  pro Blech**, bereit zum erneuten Öffnen in SheetCam. Der
  `.job`-Download ist jetzt die Hauptaktion des Ergebnisses.
- Eine Zeichnung, die mehrfach in derselben `.job` vorkommt (zum
  Beispiel vier Exemplare), ergibt **vier freie Teile**, gebündelt unter
  einer einzigen aufklappbaren Karte — jedes behält den von Ihnen
  gesetzten Startpunkt, auf das Byte genau.
- Die Einfahrts- und Ausfahrtswege sind **vor** der Berechnung
  (Vorschau der Teilekarte, vergrößerte Ansicht) und **währenddessen**
  (Live-Ansicht) zu sehen, samt Einstichpunkt; der für die Einfahrt
  freigehaltene Platz entspricht genau dem, was Sie sehen.
- Legen Sie alle Ihre Dateien auf einmal ab — auch mehr als zwanzig: Das
  Hochladen erfolgt in automatischen Stapeln, und eine abgelehnte Datei
  wird immer namentlich genannt.
- Ein einzelnes kleines Teil auf einem großen Blech wird jetzt
  verschachtelt (es lief auf einen Fehler, wenn es im Vergleich zum
  Blech winzig war).

*ES*

- Sueltas un archivo de trabajo de SheetCam (`.job`) solo, sin sus DXF:
  la geometría, la chapa, el kerf, las cantidades y tus puntos de
  partida se leen del archivo, y el nesting devuelve **un `.job` por
  chapa** listo para reabrir en SheetCam. El botón de descarga del `.job`
  es ahora la acción principal del resultado.
- Un dibujo presente varias veces en un mismo `.job` (por ejemplo,
  cuatro copias) da **cuatro piezas libres**, agrupadas bajo una sola
  ficha desplegable — cada una conserva el punto de partida que colocaste,
  byte a byte.
- Las entradas y salidas de corte se ven **antes** del cálculo (vista
  previa de la ficha, vista ampliada) y **durante** él (vista en
  directo), con el punto de perforación; el espacio reservado para la
  entrada es exactamente el que ves.
- Suelta todos tus archivos de una vez — incluso más de veinte: la subida
  se hace por lotes automáticos, y un archivo rechazado siempre se
  nombra.
- Una pieza sola en una chapa grande ahora se anida (antes daba error si
  era pequeña en comparación con la chapa).
