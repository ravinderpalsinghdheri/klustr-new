package servers

import (
	"net"
	"net/netip"
	"testing"
)

func TestPickLAN(t *testing.T) {
	const up = net.FlagUp | net.FlagRunning | net.FlagBroadcast | net.FlagMulticast
	mac := net.HardwareAddr{2, 0, 0, 0, 0, 1}
	nic := func(name string, flags net.Flags, addrs ...string) networkInterface {
		n := networkInterface{name: name, flags: flags, mac: mac}
		for _, a := range addrs {
			n.addrs = append(n.addrs, netip.MustParseAddr(a))
		}
		return n
	}
	loopback := nic("lo", net.FlagUp|net.FlagRunning|net.FlagLoopback, "127.0.0.1", "::1")
	docker := nic("docker0", up, "172.17.0.1")
	vpn := nic("tun0", net.FlagUp|net.FlagRunning|net.FlagPointToPoint, "10.8.0.2")
	ethernet := nic("enp3s0", up, "fe80::1", "10.0.0.5", "10.0.0.6")
	wifi := nic("wlp2s0", up, "192.168.1.105", "2001:db8::7")
	all := []networkInterface{loopback, docker, vpn, ethernet, wifi}

	for name, tc := range map[string]struct {
		interfaces []networkInterface
		used       []string
		want       string
	}{
		"the interface of the connection": {all, []string{"192.168.1.105", "10.0.0.5"}, "192.168.1.105"},
		"its second address":              {all, []string{"10.0.0.6"}, "10.0.0.6"},
		"a connection over IPv6":          {all, []string{"2001:db8::7"}, "192.168.1.105"},
		"through a VPN":                   {all, []string{"10.8.0.2", "192.168.1.105"}, "192.168.1.105"},
		"a VPN that takes all traffic":    {all, []string{"10.8.0.2", "10.8.0.2"}, "10.0.0.5"},
		"a server in a container":         {all, []string{"172.17.0.1", "192.168.1.105"}, "192.168.1.105"},
		"an address since given up":       {all, []string{"192.168.1.50", "192.168.1.105"}, "192.168.1.105"},
		"macOS and Windows names": {[]networkInterface{
			nic("utun3", up&^net.FlagBroadcast|net.FlagPointToPoint, "100.64.0.3"), nic("vEthernet (WSL)", up, "172.20.0.1"), nic("Wi-Fi", up, "192.168.1.9"),
		}, nil, "192.168.1.9"},
		"no cable":     {[]networkInterface{loopback, nic("eth0", net.FlagUp|net.FlagBroadcast, "10.0.0.5")}, nil, ""},
		"no DHCP":      {[]networkInterface{loopback, nic("eth0", up, "169.254.3.4")}, []string{"169.254.3.4"}, ""},
		"no interface": {nil, []string{"192.168.1.105"}, ""},
		"only virtual": {[]networkInterface{loopback, docker, vpn}, []string{"10.8.0.2"}, ""},
	} {
		// One that could not be read comes along as the zero address.
		used := []netip.Addr{{}}
		for _, a := range tc.used {
			used = append(used, netip.MustParseAddr(a))
		}
		if got := pickLAN(tc.interfaces, used); got != tc.want {
			t.Errorf("%s: %q, want %q", name, got, tc.want)
		}
	}
}

func TestLANIPNeedsNoConnection(t *testing.T) {
	ts := newTestServer(t)
	m, id := connected(t, ts)
	online := wantState(t, m, id, StateOnline)
	// "" on a computer without a network, but never the loopback address the
	// server sees.
	if online.LANIP == online.ConnectedFrom {
		t.Errorf("LAN IP %q is what the server sees", online.LANIP)
	}
	if err := m.Disconnect(id); err != nil {
		t.Fatal(err)
	}
	if got := wantState(t, m, id, StateDisconnected).LANIP; got != online.LANIP {
		t.Errorf("LAN IP %q after disconnecting, want %q", got, online.LANIP)
	}
	t.Logf("LAN IP %q", online.LANIP)
}
