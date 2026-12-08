# Replaces the mcp.kuky.solutions site block in the Caddyfile with the v2 reverse proxy.
import sys
p = sys.argv[1]; s = open(p).read()
start = s.index('mcp.kuky.solutions {')
depth, i = 0, s.index('{', start)
while True:
    if s[i] == '{': depth += 1
    elif s[i] == '}':
        depth -= 1
        if depth == 0: break
    i += 1
block = '''mcp.kuky.solutions {
    header {
        Strict-Transport-Security "max-age=31536000"
        -Server
    }
    reverse_proxy 127.0.0.1:18771 {
        flush_interval -1
    }
}'''
open(p, 'w').write(s[:start] + block + s[i + 1:])
