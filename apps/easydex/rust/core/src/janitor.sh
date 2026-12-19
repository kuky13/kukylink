# Puts back what One UI leaves behind after a virtual display: an empty desk and a
# Recents task stuck in a window. Runs as the shell user, next to the server, and
# outlives the app. These are internal commands, so anything unfamiliar means: do nothing.
#
#   sh FILE watch SCID DISPLAY    until the server of that session ends, then clean
#   sh FILE close SCID DISPLAY    only close Recents on that display
mode=$1 scid=$2 display=$3
dir=${0%/*}
note=$dir/easydex-$scid.display
case $display in '' | *[!0-9]* | 0) echo "janitor: bad display"; exit 1 ;; esac

wm() { dumpsys activity service SystemUIService WMShell "$@" </dev/null; }

# Ids of Recents tasks on display $1. With $2, also those left in a window on the phone's own screen.
recents() {
    am stack list </dev/null | awk -v d="$1" -v stray="$2" '
        /^RootTask id=[0-9]+ .*displayId=[0-9]+/ {
            id = $2; sub(/^id=/, "", id)
            match($0, /displayId=[0-9]+/); at = substr($0, RSTART + 10, RLENGTH - 10)
            kind = ""; mode = ""; next
        }
        /mActivityType=/ {
            match($0, /mActivityType=[a-z]+/); kind = substr($0, RSTART + 14, RLENGTH - 14)
            match($0, /mWindowingMode=[a-z-]+/); mode = substr($0, RSTART + 15, RLENGTH - 15); next
        }
        /^ *taskId=[0-9]+: .*RecentsActivity/ && id ~ /^[0-9]+$/ && kind == "recents" {
            if (at == d || (stray != "" && at == 0 && mode == "freeform")) print id, mode
            id = ""
        }'
}

close_recents() {
    recents "$1" "$2" | while read -r id _; do
        am stack remove "$id" </dev/null >/dev/null 2>&1
        echo "janitor: closed recents $id"
    done
}

# In a window, Recents closes with nothing. Full screen, it works as it should.
widen() {
    for _ in 1 2 3 4 5 6; do
        sleep 0.3
        id=$(recents "$1" | sed -n 's/^\([0-9]*\) freeform$/\1/p' | head -n 1)
        [ -n "$id" ] || continue
        wm desktopmode moveTaskOutOfDesk "$id" >/dev/null 2>&1
        echo "janitor: recents $id to full screen"
    done
}

# Desks of display $1 that list no window at all. A list that is missing counts as not empty.
empty_desks() {
    wm 2>/dev/null | awk -v d="$1" '
        function flush() { if (desk != "" && empty == 4) print desk; desk = ""; empty = 0 }
        /^ *DesktopRepository$/ { on = 1; next }
        on && /^ *(Preserved Displays|\[|DragToDesktop)/ { flush(); on = 0 }
        !on { next }
        /^ *Display #[0-9]+:$/ { flush(); at = $2; gsub(/[#:]/, "", at); next }
        /^ *Desk #[0-9]+:$/ { flush(); if (at == d) { desk = $2; gsub(/[#:]/, "", desk) }; next }
        /^ *(activeTasks|visibleTasks|freeformTasksInZOrder|minimizedTasks)=\[\]$/ { empty++ }
        END { flush() }'
}

# 0: gone, 1: still there, 2: cannot tell.
gone() {
    shown=$(dumpsys display </dev/null 2>/dev/null | sed -n 's/^  Display \([0-9][0-9]*\):.*/\1/p')
    case " $(echo $shown) " in
    *" $1 "*) return 1 ;;
    *" 0 "*) return 0 ;;
    *) return 2 ;;
    esac
}

clean() {
    n=0
    until gone "$1"; do
        if [ $? = 2 ] || [ $((n += 1)) -gt 20 ]; then echo "janitor: display $1 still there, left alone"; return 1; fi
        sleep 0.5
    done
    close_recents "$1" stray
    for desk in $(empty_desks "$1"); do
        wm desktopmode removeDesk "$desk" >/dev/null 2>&1
        echo "janitor: removed desk $desk of display $1"
    done
}

if [ "$mode" = close ]; then
    close_recents "$display"
    exit 0
fi

# Sessions whose own cleaner was killed. Display numbers only mean something until the phone restarts.
boot=$(cat /proc/sys/kernel/random/boot_id 2>/dev/null)
for f in "$dir"/easydex-*.display; do
    [ -f "$f" ] || continue
    read -r old when <"$f"
    other=${f##*/easydex-}
    pgrep -f "scid=${other%.display} " >/dev/null && continue
    rm -f "$f"
    case $old in '' | *[!0-9]* | 0) continue ;; esac
    [ "$when" = "$boot" ] && clean "$old"
done
echo "$display $boot" >"$note"

# The system says when it opens Recents, so nothing has to be polled.
logcat -b events -v raw -T 1 -s wm_create_activity </dev/null 2>/dev/null | while read -r line; do
    case $line in *.RecentsActivity,*) widen "$display" ;; esac
done &
ears=$!

while pgrep -f "scid=$scid " >/dev/null; do sleep 1; done
# Which of the two is the child of the other depends on the shell. Left alone, logcat
# would stay until the next event.
pkill -P "$$" logcat 2>/dev/null
pkill -P "$ears" 2>/dev/null
kill "$ears" 2>/dev/null
clean "$display" && rm -f "$note"
rm -f "$0"
echo "janitor: done"
