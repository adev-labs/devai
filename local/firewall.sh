#!/bin/sh
# Firewall for the stack network: containers reach only the internet.
# Closed for them: the host itself, the local network (router, NAS, printers, other computers), Tailscale and
# other CGNAT ranges, link-local and reserved networks, and the services of the Docker host, except DNS.
# Inside their own network (br-devai) containers talk freely: Paperclip ↔ database ↔ Console ↔ Caddy.
#
# The rules live on the Docker host, outside the containers: even with root in a container an agent cannot remove them.
# macOS: runs inside the Colima VM as a systemd unit ordered before docker.service, and again on `devai-local up`.
# Linux: runs on the host as the same systemd unit (devai-local install) and on `devai-local up`. Idempotent.
# Docker does not touch the DOCKER-USER chain, so the rules survive Docker restarts.
set -eu
BR=br-devai
IPT=iptables

chain() { # create or flush a chain
  $IPT -N "$1" 2>/dev/null || $IPT -F "$1"
}

# Traffic from containers to the outside: FORWARD → DOCKER-USER → DEVAI-EGRESS.
chain DEVAI-EGRESS
$IPT -A DEVAI-EGRESS -m conntrack --ctstate ESTABLISHED,RELATED -j RETURN
$IPT -A DEVAI-EGRESS -o "$BR" -j RETURN
# DNS: Docker's embedded DNS forwards queries to the host's name servers from the container network.
for ns in $(awk '/^nameserver/ {print $2}' /etc/resolv.conf /run/systemd/resolve/resolv.conf 2>/dev/null | grep -E '^[0-9.]+$' | sort -u); do
  $IPT -A DEVAI-EGRESS -d "$ns" -p udp --dport 53 -j RETURN
  $IPT -A DEVAI-EGRESS -d "$ns" -p tcp --dport 53 -j RETURN
done
for net in 0.0.0.0/8 10.0.0.0/8 100.64.0.0/10 169.254.0.0/16 172.16.0.0/12 192.0.0.0/24 192.168.0.0/16 198.18.0.0/15 224.0.0.0/4 240.0.0.0/4; do
  $IPT -A DEVAI-EGRESS -d "$net" -j REJECT --reject-with icmp-net-prohibited
done
# Offline mode (devai-local restore --offline): the internet is closed too, so a restored copy can neither call
# models nor write to external services.
if [ -f /etc/devai-offline ]; then
  $IPT -A DEVAI-EGRESS -j REJECT --reject-with icmp-net-prohibited
fi

$IPT -N DOCKER-USER 2>/dev/null || true
$IPT -C DOCKER-USER -i "$BR" -j DEVAI-EGRESS 2>/dev/null || $IPT -I DOCKER-USER 1 -i "$BR" -j DEVAI-EGRESS

# Container traffic to the Docker host itself (its addresses, the bridge gateway): only DNS and replies.
chain DEVAI-INPUT
$IPT -A DEVAI-INPUT -m conntrack --ctstate ESTABLISHED,RELATED -j RETURN
$IPT -A DEVAI-INPUT -p udp --dport 53 -j RETURN
$IPT -A DEVAI-INPUT -p tcp --dport 53 -j RETURN
$IPT -A DEVAI-INPUT -j REJECT --reject-with icmp-port-unreachable
$IPT -C INPUT -i "$BR" -j DEVAI-INPUT 2>/dev/null || $IPT -I INPUT 1 -i "$BR" -j DEVAI-INPUT

# The stack network has no IPv6; block it anyway in case it gets enabled.
if command -v ip6tables >/dev/null 2>&1; then
  ip6tables -N DEVAI-EGRESS6 2>/dev/null || ip6tables -F DEVAI-EGRESS6
  ip6tables -A DEVAI-EGRESS6 -j REJECT
  ip6tables -C FORWARD -i "$BR" -j DEVAI-EGRESS6 2>/dev/null || ip6tables -I FORWARD 1 -i "$BR" -j DEVAI-EGRESS6
  ip6tables -C INPUT -i "$BR" -j DEVAI-EGRESS6 2>/dev/null || ip6tables -I INPUT 1 -i "$BR" -j DEVAI-EGRESS6
fi
echo "devai firewall: ok$( [ -f /etc/devai-offline ] && echo ' (offline)' || true)"
