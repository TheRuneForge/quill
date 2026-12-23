#!/bin/sh
# One-time settings import, sourced by entrypoint.sh.
#
# Put NAME=value lines in /data/import.env and restart the container: the
# values are merged into /data/settings.env (readable only by the container
# user) and import.env is deleted. To change a value later, drop a new
# import.env with just that line; NAME= with nothing after it removes the
# setting. Non-empty variables from docker-compose.yml win over saved ones.

settings=/data/settings.env
import=/data/import.env

if [ -f "${import}" ]; then
  # Att radera kräver bara katalogen, så en oläslig fil måste stoppa här, annars går den
  # förlorad. Detsamma gäller sparade inställningar, som sammanslagningen skulle skriva över.
  for file in "${import}" "${settings}"; do
    if [ -e "${file}" ] && [ ! -r "${file}" ]; then
      echo "Cannot read ${file}; make it readable for the container user. Nothing was imported." >&2
      exit 1
    fi
  done
  # En rad som skulle kastas gör att hela filen sparas, så att inget försvinner obemärkt.
  # Byte order mark, som Windows-program kan skriva först, hör inte till raden.
  bom=$(printf '\357\273\277')
  if ! awk -v bom="${bom}" 'NR == 1 && index($0, bom) == 1 { $0 = substr($0, length(bom) + 1) }
      { sub(/\r$/, "") }
      !/^([A-Z][A-Z0-9_]*=|[[:space:]]*(#|$))/ { printf "%s%d", (bad++ ? ", " : ""), NR }
      END { exit bad ? 1 : 0 }' "${import}" >/tmp/import-bad-lines; then
    bad=$(cat /tmp/import-bad-lines)
    echo "${import}: line ${bad} is not NAME=value or a # comment (save it as UTF-8). Nothing was imported." >&2
    exit 1
  fi
  merged=$(mktemp)
  # Later lines win: existing settings first, then the import.
  {
    [ -f "${settings}" ] && cat "${settings}"
    cat "${import}"
    echo
  } |
    awk -F= -v bom="${bom}" 'index($0, bom) == 1 { $0 = substr($0, length(bom) + 1) }
         { sub(/\r$/, "") }
         /^[A-Z][A-Z0-9_]*=/ { name = $1; value[name] = substr($0, length(name) + 2);
                                    if (!(name in seen)) { seen[name] = 1; order[++n] = name } }
             END { for (i = 1; i <= n; i++) if (value[order[i]] != "") print order[i] "=" value[order[i]] }' \
      >"${merged}"
  mv "${merged}" "${settings}"
  if rm -f "${import}" 2>/dev/null && [ ! -e "${import}" ]; then
    echo "Imported settings into ${settings} and deleted ${import}."
  else
    echo "Imported settings into ${settings}, but could not delete ${import}; remove it yourself." >&2
  fi
fi

if [ -f "${settings}" ]; then
  cr=$(printf '\r')
  while IFS= read -r line; do
    line=${line%"${cr}"}
    case "${line}" in
      [A-Z]*=*)
        name=${line%%=*}
        [ -n "$(printenv "${name}" || true)" ] || export "${line?}"
        ;;
      *) ;;
    esac
  done <"${settings}"
fi
