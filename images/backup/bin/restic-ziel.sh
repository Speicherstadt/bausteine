# shellcheck shell=bash
# Von gemeinsam.sh eingebunden: Ziel und Meldungen des Backups ohne Zugangsdaten, für das Log des Containers und die
# Statusdatei (Herkunft im README). test/restic-ziel.test.ts prüft die Regeln an Meldungen von restic und Go.

# Ist das Backup eingeschaltet? Ohne Ziel läuft nichts, und der Status sagt „ausgeschaltet“. Diese Datei ist die einzige,
# die RESTIC_REPOSITORY liest (test/restic-ziel.test.ts); die übrigen Skripte fragen hier.
eingeschaltet() {
  [ -n "${RESTIC_REPOSITORY:-}" ]
}

# Läuft das Ziel über rclone, und welchen Abschnitt nennt die Adresse?
ziel_ist_rclone() {
  case "${RESTIC_REPOSITORY:-}" in
    rclone:*) return 0 ;;
    *) return 1 ;;
  esac
}

# Abschnitt aus rclone:<abschnitt>:<pfad>. Die Form rclone::<typ>,<parameter>:<pfad> bringt alles selbst mit und
# braucht keine Datei; dann bleibt der Name leer. Parameter hinter dem Abschnitt (rclone:<abschnitt>,pass=…:<pfad>,
# rclone-Doku „Connection strings“) gehören nicht zum Namen und nicht ins Log.
rclone_ziel_abschnitt() {
  case "${RESTIC_REPOSITORY:-}" in
    rclone::*) printf '' ;;
    rclone:*) printf '%s' "${RESTIC_REPOSITORY#rclone:}" | cut -d: -f1 | cut -d, -f1 ;;
  esac
}

# Text auf stdin ohne die Parameter einer rclone-Verbindungszeichenkette (rclone::sftp,pass=…:pfad; Herkunft der Regel im
# README). $1 ist der Ausdruck für den Abschnittsnamen davor; er nimmt mehr, als rclone erlaubt (rclone-Doku „Valid remote
# names“: auch Leerzeichen, + und @ und Buchstaben außerhalb von ASCII), damit auch hinter einem falschen Namen nichts
# stehen bleibt. Ein Anführungszeichen zählt nur am Anfang eines Parameters oder seines Werts, auch nach Leerraum; ein
# verdoppeltes gehört zum Text (in JSON steht \" statt "). Fehlt das schließende, fällt alles danach weg. Ohne
# Anführungszeichen am Anfang reicht ein Wert bis zum nächsten Komma oder Doppelpunkt, auch über ein ' mittendrin
# (O'Brien). Weitere Argumente gehen an sed: -z nimmt den ganzen Text als ein Stück, damit ein Wert in Anführungszeichen
# über Zeilenenden reicht.
rclone_without_parameters() {
  local zitat name="$1" d=$'\001'
  read -r zitat <<'EOF'
([[:blank:]]*(\\"([^"\\]|\\[^"]|\\"\\")*(\\"|$)|"([^"]|"")*("|$)|'([^']|'')*('|$)))?
EOF
  shift
  sed -E "$@" "s$d(^|[^[:alnum:]_]|\\\\[nrt])(rclone::?$name)(,$zitat[^=,:\\n]*(=$zitat[^,:\\n]*)?)+$d\\1\\2${d}gI"
}

# RESTIC_REPOSITORY ohne Zugangsdaten: die Parameter einer rclone-Verbindungszeichenkette, Nutzer und Passwort einer
# Adresse (credentials_from_address) und den Nutzer von sftp:nutzer@host. Anders als in einer Meldung beenden Leerraum
# und " die Zugangsdaten einer Adresse hier nicht, sie gehören zum Passwort. rclone zuerst: Eine Adresse mit @ in den
# Parametern risse sonst deren Anführungszeichen auseinander.
target_without_credentials() {
  printf '%s\n' "${RESTIC_REPOSITORY:-}" | rclone_without_parameters '[^,:]+' -z | credentials_from_address | sed -E \
    -e 's#^sftp:([^/][^/@]*)@#sftp:#'
}

# Text auf stdin ohne Zugangsdaten, etwa eine Fehlermeldung von restic: dieselben Regeln, eine Adresse reicht hier bis zum
# nächsten Leerraum oder ". Kann Go (net/url, von restic genutzt) die Adresse nicht lesen, etwa bei / ? # Leerraum " oder
# Umlauten im Passwort, nennt seine Meldung sie in Go-Schreibweise samt Passwort, dazu Teile davon als Port oder Escape:
# parse "https://nutzer:ab cd@host/": net/url: invalid userinfo, parse "https://nutzer:ab": invalid port ":ab" after host.
# Daraus fallen Adresse und diese Teile ganz weg: parse "https://": net/url: invalid userinfo. sftp: und rclone: zählen
# auch direkt hinter \n, wie in der JSON-Meldung von restic --json („unable to open config file: …\nrclone::sftp,…“).
message_without_credentials() {
  # In einer Meldung endet ein Name auch an Anführungszeichen, \, [ ] und Steuerzeichen
  local name
  read -r name <<'EOF'
[^][:cntrl:][,:"'\\]+
EOF
  geheime_teile_entfernen | rclone_without_parameters "$name" | credentials_from_address meldung | sed -E \
    -e 's#(^|[^[:alnum:]_]|\\[nrt])sftp:[^/[:space:]@]+@#\1sftp:#g' \
    -e 's%((^|[^[:alnum:]_])parse \\?"[A-Za-z][A-Za-z0-9+.-]*://)([^"\\]|\\.)*(\\?": )%\1\4%g' \
    -e 's%(invalid (port|URL escape|character)) \\?"([^"\\]|\\.)*\\?"%\1%g'
}

# Die geheimen Teile des eingestellten Ziels, einer je Zeile: Nutzer und Passwort einer Adresse samt @ (was
# credentials_from_address wegnimmt) und die Parameter einer rclone-Verbindungszeichenkette samt Komma (was
# target_without_credentials wegnimmt). Leer, wenn das Ziel keine hat.
geheime_teile() {
  local ziel="${RESTIC_REPOSITORY:-}" ohne
  ohne="$(target_without_credentials)"
  [ "$ziel" != "$ohne" ] || return 0
  # Das Ziel ohne Zugangsdaten ist das Ziel mit einem herausgeschnittenen Stück: gleicher Anfang, gleiches Ende
  local i=0 n=${#ohne}
  while [ "$i" -lt "$n" ] && [ "${ziel:i:1}" = "${ohne:i:1}" ]; do i=$((i + 1)); done
  printf '%s\n' "${ziel:i:${#ziel}-n}"
}

# Text auf stdin ohne die geheimen Teile des eingestellten Ziels, wörtlich, wo immer sie stehen. Das fängt Meldungen,
# die das Ziel in anderer Form nennen als restic, etwa rclone: Failed to create file system for ":sftp,host=…,pass=…:pfad"
# (rclone 1.76.0, Angriffstest in test/image.sh). Ein Stück unter vier Zeichen bleibt stehen, damit kein gewöhnliches
# Wort aus Meldungen fällt; solche Stücke fangen die Regeln in message_without_credentials. Dazu dasselbe Stück in
# Go-Schreibweise (%q: \" und \\ statt " und \), wie rclone die Verbindungszeichenkette zitiert (pass=\"…\"), und diese
# noch einmal in JSON-Schreibweise, wie restic --json die Meldung weitergibt (Angriffstest in test/restic-ziel.test.ts).
geheime_teile_entfernen() {
  GEHEIM="$(geheime_teile)" awk '
    function zitiert(s,   i, c, o) {
      o = ""
      for (i = 1; i <= length(s); i++) {
        c = substr(s, i, 1)
        if (c == "\\" || c == "\"") o = o "\\"
        o = o c
      }
      return o
    }
    function entfernen(teil,   i, out) {
      out = ""
      while ((i = index($0, teil)) > 0) { out = out substr($0, 1, i - 1); $0 = substr($0, i + length(teil)) }
      $0 = out $0
    }
    BEGIN { teil[1] = zitiert(zitiert(ENVIRON["GEHEIM"])); teil[2] = zitiert(ENVIRON["GEHEIM"]); teil[3] = ENVIRON["GEHEIM"] }
    {
      if (length(teil[3]) >= 4) for (n = 1; n <= 3; n++) entfernen(teil[n])
      print
    }'
}

# Fehlerausgabe eines Laufs ohne Zugangsdaten (backup.sh und restore-check.sh leiten ihren stderr hier durch). Zeile für
# Zeile, weil awk und sed in einer Pipe puffern: Eine Meldung käme sonst erst am Ende des Laufs im Log an.
stream_without_credentials() {
  local line
  while IFS= read -r line || [ -n "$line" ]; do
    message_without_credentials <<< "$line"
  done
}

# Legt das Repository an (backup.sh beim ersten Lauf). Auch die Ausgabe von restic init läuft durch den Filter: restic
# nennt das Repository dort über location.StripPassword, das für sftp:, s3: und rclone: die Adresse unverändert lässt
# (location.NoPassword) und für rest: den Nutzer zeigt (restic 0.19.1, cmd/restic/cmd_init.go).
init_repository() {
  local out
  echo "Lege das restic-Repository $(target_without_credentials) an …"
  if ! out="$(restic init 2>&1)"; then
    message_without_credentials <<< "$out" >&2
    return 1
  fi
  message_without_credentials <<< "$out"
}

# Nutzer und Passwort einer Adresse nach ://: wie bei Go url.Parse in restic bis zum letzten @ vor Pfad und Abfrage,
# wenn danach ein Host folgt. Hat dieser Teil kein @, steht oft ein Passwort mit unkodiertem / davor: dann nach nutzer:
# bis zum ersten @, auf das ein Host folgt. Folgt keinem @ ein Host, aber die Authority hat eins, fällt sie bis dorthin
# trotzdem weg: lieber ein falsches Ziel als ein Passwort. Ohne nutzer: und ohne @ in der Authority bleibt ein @ im Pfad
# stehen (rest:https://h/app@2026). Ohne Argument ist jede Zeile ein Ziel mit einer Adresse; mit „meldung“ zählt jede
# Adresse der Zeile, jeweils bis zum nächsten Leerraum oder ". Nur POSIX-awk ohne Zeichenklassen, damit mawk, gawk und
# busybox gleich rechnen.
credentials_from_address() {
  awk -v meldung="${1:-}" '
    # Länge von s vor dem ersten Zeichen aus stop
    function upto(s, stop,   i) {
      for (i = 1; i <= length(s); i++) if (index(stop, substr(s, i, 1))) return i - 1
      return length(s)
    }
    # Beginnt s mit einem Host samt optionalem Port: [IPv6] oder ohne @ : [ ] Leerraum und "? Leerraum und " am Ende
    # gehören nicht zum Host (rest:https://u:p@host "…), ebenso ein Doppelpunkt hinter dem Port am Ende einer Adresse
    # in einer Meldung (unable to open repository at rest:https://u:p@host:8000: …).
    function is_host(s,   h) {
      h = substr(s, 1, upto(s, "/?#\\"))
      sub(/[ \t"]+$/, "", h)
      if (!sub(/:[0-9]+:$/, "", h)) sub(/:[0-9]*$/, "", h)
      if (h ~ /^\[[0-9A-Fa-f:.]*\]$/) return 1
      return !(index(h, "@") || index(h, ":") || index(h, "[") || index(h, "]") || index(h, " ") || index(h, "\t") || index(h, "\""))
    }
    # rest ist der Teil hinter ://, zurück kommt er ohne Nutzer und Passwort
    function strip(rest,   authority, last, colon, p) {
      authority = substr(rest, 1, upto(rest, "/?#"))
      for (last = length(authority); last > 0; last--) if (substr(authority, last, 1) == "@") break
      if (last > 0 && is_host(substr(rest, last + 1))) return substr(rest, last + 1)
      colon = index(authority, ":")
      if (colon && !index(substr(authority, 1, colon), "[")) {
        for (p = colon + 1; p <= length(rest); p++)
          if (substr(rest, p, 1) == "@" && is_host(substr(rest, p + 1))) return substr(rest, p + 1)
      }
      if (last > 0) return substr(rest, last + 1)
      return rest
    }
    !meldung {
      i = index($0, "://")
      if (!i) { print; next }
      print substr($0, 1, i + 2) strip(substr($0, i + 3))
      next
    }
    {
      out = ""
      line = $0
      while ((i = index(line, "://")) > 0) {
        out = out substr(line, 1, i + 2)
        line = substr(line, i + 3)
        n = upto(line, " \t\"")
        line = strip(substr(line, 1, n)) substr(line, n + 1)
      }
      print out line
    }'
}
