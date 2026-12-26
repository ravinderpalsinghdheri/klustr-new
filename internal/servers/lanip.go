package servers

import (
	"net"
	"net/netip"
	"strings"
)

// lanIP is this computer's own IPv4 address on its Ethernet or Wi-Fi network,
// "" when it has none. With several of them, the one the connection to s goes
// out through comes first. A NAT or VPN on the way does not change it.
func (m *Manager) lanIP(s Server) string {
	c := m.conn(s.ID)
	c.mu.Lock()
	client := c.client
	c.mu.Unlock()
	var used []netip.Addr
	if client != nil {
		used = append(used, addrOf(client.LocalAddr()))
	}
	// A name is left alone, as looking it up would send a request.
	if _, err := netip.ParseAddr(s.Host); err == nil {
		used = append(used, routeSource(s.Host))
	}
	// Reserved for documentation, so only the default route leads there.
	used = append(used, routeSource("192.0.2.1"))
	return pickLAN(networkInterfaces(), used)
}

type networkInterface struct {
	name  string
	flags net.Flags
	mac   net.HardwareAddr
	addrs []netip.Addr
}

func networkInterfaces() []networkInterface {
	all, err := net.Interfaces()
	if err != nil {
		return nil
	}
	out := make([]networkInterface, 0, len(all))
	for _, i := range all {
		n := networkInterface{name: i.Name, flags: i.Flags, mac: i.HardwareAddr}
		addrs, err := i.Addrs()
		if err != nil {
			continue
		}
		for _, a := range addrs {
			if ipNet, ok := a.(*net.IPNet); ok {
				if ip, ok := netip.AddrFromSlice(ipNet.IP); ok {
					n.addrs = append(n.addrs, ip.Unmap())
				}
			}
		}
		out = append(out, n)
	}
	return out
}

// pickLAN returns the IPv4 address of the LAN interface that holds the first
// of used, or of the first LAN interface when none does: a VPN's address, for
// one, is not on the LAN.
func pickLAN(interfaces []networkInterface, used []netip.Addr) string {
	for _, want := range used {
		for _, i := range interfaces {
			for _, have := range i.addrs {
				if have != want.WithZone("") {
					continue
				}
				if ip := i.lanIPv4(want); ip != "" {
					return ip
				}
			}
		}
	}
	for _, i := range interfaces {
		if ip := i.lanIPv4(netip.Addr{}); ip != "" {
			return ip
		}
	}
	return ""
}

// lanIPv4 is the address of a LAN interface: used when it has that one, which
// may be IPv6, else its first.
func (i networkInterface) lanIPv4(used netip.Addr) string {
	if !i.isLAN() {
		return ""
	}
	found := ""
	for _, ip := range i.addrs {
		// A link-local address is what an interface gives itself when it got none.
		if !ip.Is4() || ip.IsLinkLocalUnicast() {
			continue
		}
		if ip == used {
			return ip.String()
		}
		if found == "" {
			found = ip.String()
		}
	}
	return found
}

// virtualInterfaces are the names containers, virtual machines and VPNs give
// to interfaces that otherwise look like Ethernet.
var virtualInterfaces = []string{
	"docker", "br-", "veth", "virbr", "vnet", "vmnet", "vboxnet", "cni", "flannel", "cali", "cilium", "podman", "lxc", "lxd", "incus",
	"kube", "tun", "tap", "wg", "zt", "tailscale", "bridge1", "awdl", "llw", "ap1", "anpi",
	"vethernet", "vmware", "virtualbox", "hyper-v", "openvpn", "nordlynx", "wireguard", "zerotier",
}

// isLAN tells a working Ethernet or Wi-Fi interface from loopback, tunnels and
// virtual networks.
func (i networkInterface) isLAN() bool {
	const working = net.FlagUp | net.FlagRunning | net.FlagBroadcast
	if i.flags&working != working || i.flags&(net.FlagLoopback|net.FlagPointToPoint) != 0 || len(i.mac) != 6 {
		return false
	}
	name := strings.ToLower(i.name)
	for _, prefix := range virtualInterfaces {
		if strings.HasPrefix(name, prefix) {
			return false
		}
	}
	return true
}

// routeSource asks the system which of its addresses it would use to reach ip.
// Connecting a UDP socket picks the route and sends nothing.
func routeSource(ip string) netip.Addr {
	conn, err := net.Dial("udp", net.JoinHostPort(ip, "9"))
	if err != nil {
		return netip.Addr{}
	}
	defer func() { _ = conn.Close() }()
	return addrOf(conn.LocalAddr())
}

func addrOf(addr net.Addr) netip.Addr {
	parsed, _ := netip.ParseAddrPort(addr.String())
	return parsed.Addr().Unmap()
}
