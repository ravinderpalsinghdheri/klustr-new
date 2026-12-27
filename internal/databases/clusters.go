package databases

import (
	"cmp"
	"fmt"
	"maps"
	"net"
	"slices"
	"strings"
)

// ClusterNode is a member of a cluster: a database that is monitored itself, or
// one that only the others tell of.
type ClusterNode struct {
	ID         string   `json:"id"`
	InstanceID string   `json:"instanceId"`
	Name       string   `json:"name"`
	Addr       string   `json:"addr"`
	Role       string   `json:"role"`
	State      string   `json:"state"`
	Health     string   `json:"health"`
	LagSeconds *float64 `json:"lagSeconds"`
	LagBytes   *float64 `json:"lagBytes"`
	Detail     string   `json:"detail"`
	// Upstream is the ID of the node this one replicates from.
	Upstream string `json:"upstream"`
}

type Cluster struct {
	ID     string `json:"id"`
	Name   string `json:"name"`
	Kind   string `json:"kind"`
	Engine string `json:"engine"`
	Mode   string `json:"mode"`
	// Phase is what an operator says of the cluster, "" without one.
	Phase  string `json:"phase"`
	Health string `json:"health"`
	// Failover says whether another node could take over, "" when unknown.
	Failover      string        `json:"failover"`
	FailoverReady bool          `json:"failoverReady"`
	Problems      []string      `json:"problems"`
	Nodes         []ClusterNode `json:"nodes"`
	// Metrics are averages over the monitored nodes, except qps, a sum, and
	// replication_lag_s, the largest.
	Metrics map[string]float64 `json:"metrics"`
}

const readyLag = 30 // Seconds a replica may be behind and still take over.

func loopback(host string) bool {
	ip := net.ParseIP(host)
	return host == "localhost" || ip != nil && ip.IsLoopback()
}

func hostOf(addr string) string {
	if host, _, err := net.SplitHostPort(addr); err == nil {
		return host
	}
	return addr
}

type member struct {
	in Instance
	st Status
}

// is tells how surely name means this member: 2 for its own name or address, 1
// for its host only, which another member may share.
func (m member) is(name string) int {
	if name == "" {
		return 0
	}
	if name == m.in.address() && !loopback(m.in.Host) || slices.Contains(m.st.Replication.Self, name) {
		return 2
	}
	host := hostOf(name)
	if loopback(host) {
		return 0
	}
	// Inside its namespace a Service goes by its name alone.
	if m.in.Route == RouteKubernetes && host == m.in.KubeService {
		return 2
	}
	if host == m.in.Host || slices.ContainsFunc(m.st.Replication.Self, func(s string) bool { return hostOf(s) == host }) {
		return 1
	}
	return 0
}

func findMember(members []member, not string, names ...string) *member {
	for sure := 2; sure > 0; sure-- {
		var found *member
		for i := range members {
			if members[i].in.ID != not && slices.ContainsFunc(names, func(n string) bool { return members[i].is(n) >= sure }) {
				if found != nil {
					found = nil
					break
				}
				found = &members[i]
			}
		}
		if found != nil {
			return found
		}
	}
	return nil
}

// groupClusters puts databases together that the user gave the same cluster
// name or that belong to the same replication.
func groupClusters(members []member) []Cluster {
	parent := make([]int, len(members))
	for i := range parent {
		parent[i] = i
	}
	var root func(int) int
	root = func(i int) int {
		if parent[i] != i {
			parent[i] = root(parent[i])
		}
		return parent[i]
	}
	same := func(a, b member) bool {
		if a.in.Cluster != "" || b.in.Cluster != "" {
			if a.in.Cluster != "" && b.in.Cluster != "" {
				return strings.EqualFold(a.in.Cluster, b.in.Cluster)
			}
		}
		ra, rb := a.st.Replication, b.st.Replication
		if ra.Kind == "" && rb.Kind == "" {
			return false
		}
		if ra.Key != "" && ra.Key == rb.Key || ra.Operated != "" && ra.Operated == rb.Operated {
			return true
		}
		// An arbiter has no accounts, so it cannot tell the id of its set.
		knows := func(r Replication, m member) bool {
			return slices.ContainsFunc(r.Peers, func(p Peer) bool { return m.is(p.Addr) == 2 })
		}
		if ra.Kind == mongoSet && rb.Kind == mongoSet && (ra.Key == "" || rb.Key == "") && knows(ra, b) && knows(rb, a) {
			return true
		}
		// A sentinel watches Redis servers that do not know of it, as a mongos
		// does the shards.
		if watches(rb.Role) {
			a, b, ra, rb = b, a, rb, ra
		}
		return watches(ra.Role) && b.in.Engine == a.in.Engine && knows(ra, b)
	}
	for i := range members {
		for j := range i {
			if same(members[i], members[j]) {
				parent[root(i)] = root(j)
			}
		}
	}
	groups := map[int][]member{}
	for i, m := range members {
		groups[root(i)] = append(groups[root(i)], m)
	}
	out := []Cluster{}
	for _, i := range slices.Sorted(maps.Keys(groups)) {
		g := groups[i]
		if one := slices.DeleteFunc(slices.Clone(g), func(m member) bool {
			// A URI for the whole set answers as one of its members, which may be
			// monitored on its own as well.
			return m.in.whole() && slices.ContainsFunc(g, func(o member) bool {
				return (!o.in.whole() || o.in.ID < m.in.ID) && slices.ContainsFunc(m.st.Replication.Self, func(s string) bool { return slices.Contains(o.st.Replication.Self, s) })
			})
		}); len(one) < len(g) {
			g = one
		}
		if len(g) == 1 && g[0].in.Cluster == "" && g[0].st.Replication.Kind == "" {
			continue
		}
		out = append(out, buildCluster(g))
	}
	slices.SortFunc(out, func(a, b Cluster) int { return cmp.Compare(strings.ToLower(a.Name), strings.ToLower(b.Name)) })
	return out
}

func buildCluster(members []member) Cluster {
	slices.SortFunc(members, func(a, b member) int { return cmp.Compare(a.in.Name, b.in.Name) })
	c := Cluster{Engine: members[0].in.Engine, Problems: []string{}, Nodes: []ClusterNode{}, Metrics: map[string]float64{}}
	at := map[string]int{}
	sums, counts := map[string]float64{}, map[string]float64{}
	for _, m := range members {
		rep := m.st.Replication
		c.Name, c.Phase = cmp.Or(c.Name, m.in.Cluster), cmp.Or(c.Phase, rep.Phase)
		if c.Kind == "" || rep.Kind == "Redis Sentinel" || rep.Kind == mongoSharded || rep.Kind == "CloudNativePG" {
			c.Kind = cmp.Or(rep.Kind, c.Kind)
		}
		if (rep.Role != "replica" || rep.Kind == mongoSet) && rep.Kind != "ClickHouse cluster" {
			c.Mode = cmp.Or(c.Mode, rep.Mode)
		}
		// The smallest, so that the order in which databases answer plays no part.
		if c.ID == "" || m.in.ID < c.ID {
			c.ID = m.in.ID
		}
		at[m.in.ID] = len(c.Nodes)
		n := ClusterNode{ID: m.in.ID, InstanceID: m.in.ID, Name: m.in.Name, Addr: m.in.address(), Role: rep.Role, State: m.st.State, Health: m.st.Health}
		if rep.Kind == "ClickHouse cluster" {
			n.Detail, c.Mode = rep.Mode, "asynchronous"
		}
		if v, ok := m.st.Metrics["replication_lag_s"]; ok && rep.Role != "primary" && holdsData(rep.Role) {
			n.LagSeconds = limit(v)
		}
		if rep.Problem != "" {
			c.Problems = append(c.Problems, m.in.Name+": "+rep.Problem)
			if n.Health == HealthHealthy && m.st.Metrics["replication_broken"] > 0 {
				n.Health = Warning
			}
		}
		if m.st.Problem != "" {
			c.Problems = append(c.Problems, m.in.Name+": "+m.st.Problem)
		}
		c.Nodes = append(c.Nodes, n)
		for k, v := range m.st.Metrics {
			sums[k], counts[k] = sums[k]+v, counts[k]+1
		}
	}
	if c.Name == "" {
		c.Name = members[0].in.Name
		for _, m := range members {
			if op := m.st.Replication.Operated; op != "" {
				c.Name = op[strings.LastIndex(op, "/")+1:]
				break
			}
			if m.st.Replication.Role == "primary" {
				c.Name = m.in.Name
				break
			}
		}
	}
	peerNode := func(p Peer, not string) int {
		if m := findMember(members, not, p.Addr, p.Name); m != nil {
			return at[m.in.ID]
		}
		id := "peer:" + cmp.Or(p.Addr, p.Name)
		if i, ok := at[id]; ok {
			return i
		}
		at[id] = len(c.Nodes)
		c.Nodes = append(c.Nodes, ClusterNode{ID: id, Name: cmp.Or(p.Name, p.Addr), Addr: p.Addr, Role: p.Role, State: p.State, Health: HealthHealthy, Detail: p.Detail})
		return at[id]
	}
	for _, m := range members {
		rep := m.st.Replication
		own := at[m.in.ID]
		sentinelPrimary := -1
		// The address of a replica behind NAT is not the one it is monitored at.
		// It is not another node then.
		hidden := 0
		for _, o := range members {
			if o.st.Replication.Role == "replica" && o.in.Engine != Redis {
				hidden++
			}
		}
		for _, p := range rep.Peers {
			if p.Detail == addressOnly && findMember(members, m.in.ID, p.Addr) != nil {
				hidden--
			}
		}
		for _, p := range rep.Peers {
			if p.Detail == addressOnly && hidden > 0 && findMember(members, m.in.ID, p.Addr) == nil {
				hidden--
				continue
			}
			i := peerNode(p, m.in.ID)
			n := &c.Nodes[i]
			if n.InstanceID == "" {
				n.Role = cmp.Or(n.Role, p.Role)
				if !p.Healthy {
					n.Health, n.State = HealthOffline, p.State
				}
			}
			if n.Detail == "" && rep.Role != "sentinel" {
				n.Detail = p.Detail
			}
			if p.LagSeconds != nil && n.LagSeconds == nil {
				n.LagSeconds = p.LagSeconds
			}
			if p.LagBytes != nil {
				n.LagBytes = p.LagBytes
			}
			switch {
			case rep.Role == "sentinel" && p.Role == "primary":
				sentinelPrimary = i
			case rep.Role == "sentinel" && p.Role == "replica" && sentinelPrimary >= 0:
				n.Upstream = cmp.Or(n.Upstream, c.Nodes[sentinelPrimary].ID)
			case rep.Role == "primary" && p.Role == "replica" && rep.Kind != "Redis Cluster" && !strings.HasPrefix(p.Detail, "replica of "):
				n.Upstream = c.Nodes[own].ID
			case strings.HasPrefix(p.Detail, "replica of "):
				if addr := strings.TrimPrefix(p.Detail, "replica of "); addr != "" {
					if slices.Contains(rep.Self, addr) {
						n.Upstream = c.Nodes[own].ID
					} else {
						n.Upstream = "peer:" + addr
					}
				}
			}
		}
		if rep.Role == "replica" && rep.Upstream != "" && c.Nodes[own].Upstream == "" {
			host := hostOf(rep.Upstream)
			i := -1
			if u := findMember(members, m.in.ID, rep.Upstream, host); u != nil {
				i = at[u.in.ID]
			} else if primaries := slices.DeleteFunc(slices.Clone(members), func(o member) bool { return o.st.Replication.Role != "primary" }); len(primaries) == 1 {
				// The name it is known by there differs, but there is only one.
				i = at[primaries[0].in.ID]
			} else {
				i = peerNode(Peer{Name: rep.Upstream, Addr: rep.Upstream, Role: "primary", State: "not monitored", Healthy: true}, m.in.ID)
			}
			c.Nodes[own].Upstream = c.Nodes[i].ID
		}
	}
	// Peers of a peer, as in a Redis Cluster, may meanwhile be members.
	for i := range c.Nodes {
		if addr, ok := strings.CutPrefix(c.Nodes[i].Upstream, "peer:"); ok {
			if m := findMember(members, "", addr); m != nil {
				c.Nodes[i].Upstream = m.in.ID
			}
		}
	}
	for _, k := range []string{"cpu_pct", "mem_pct", "disk_pct"} {
		if counts[k] > 0 {
			c.Metrics[k] = sums[k] / counts[k]
		}
	}
	for _, k := range []string{"qps", "connections"} {
		if counts[k] > 0 {
			c.Metrics[k] = sums[k]
		}
	}
	for _, n := range c.Nodes {
		if n.LagSeconds != nil {
			c.Metrics["replication_lag_s"] = max(c.Metrics["replication_lag_s"], *n.LagSeconds)
		}
	}
	judgeCluster(&c)
	return c
}

// watches tells the roles that know of servers that do not know of them.
func watches(role string) bool { return role == "sentinel" || role == "router" }

func holdsData(role string) bool { return !watches(role) && role != "arbiter" }

func judgeCluster(c *Cluster) {
	up := func(n ClusterNode) bool { return n.Health != HealthOffline && n.Health != HealthUnknown }
	var primaries, primariesUp, down, unknown, ready, replicas, data, dataUp int
	for _, n := range c.Nodes {
		switch {
		case n.Health == HealthOffline:
			down++
		case n.Health == HealthUnknown:
			unknown++
		}
		if holdsData(n.Role) {
			data++
			if up(n) {
				dataUp++
			}
		}
		switch n.Role {
		case "primary":
			primaries++
			if up(n) {
				primariesUp++
			}
		case "replica":
			replicas++
			if up(n) && (n.LagSeconds == nil || *n.LagSeconds <= readyLag) {
				ready++
			}
		}
	}
	worst := func(health string) bool {
		return slices.ContainsFunc(c.Nodes, func(n ClusterNode) bool { return n.Health == health })
	}
	switch {
	case unknown == len(c.Nodes):
		c.Health = HealthUnknown
	case primaries > 0 && primariesUp < primaries && down > 0, dataUp == 0, replicas > 0 && primaries == 0 && unknown == 0, worst(Critical):
		c.Health = Critical
	case down > 0, unknown > 0, worst(Warning):
		c.Health = Warning
	default:
		c.Health = HealthHealthy
	}
	if replicas > 0 && primaries == 0 {
		c.Problems = append(c.Problems, "No primary is known.")
	}
	switch c.Kind {
	case "Galera Cluster":
		// The rest must still be more than half.
		c.FailoverReady = dataUp-1 > data/2
		c.Failover = fmt.Sprintf("%d of %d nodes up", dataUp, data)
		if !c.FailoverReady {
			c.Failover += "; losing one more stops writes"
		}
	case "ClickHouse cluster":
		shards := map[string]int{}
		for _, n := range c.Nodes {
			shard, _, _ := strings.Cut(n.Detail, ",")
			if up(n) {
				shards[shard]++
			} else {
				shards[shard] += 0
			}
		}
		c.FailoverReady, c.Failover = true, "Every shard has another replica"
		for _, shard := range slices.Sorted(maps.Keys(shards)) {
			if shards[shard] < 2 {
				c.FailoverReady, c.Failover = false, strings.ToUpper(shard[:min(1, len(shard))])+shard[min(1, len(shard)):]+" has no other replica"
				break
			}
		}
	case mongoSet:
		voters, votersUp := 0, 0
		for _, n := range c.Nodes {
			voters++
			if up(n) {
				votersUp++
			}
		}
		c.FailoverReady = ready > 0 && votersUp-1 > voters/2
		c.Failover = fmt.Sprintf("%d of %d replicas could take over", ready, replicas)
		switch {
		case replicas == 0:
			c.Failover = "There is no replica"
		case ready > 0 && !c.FailoverReady:
			c.Failover = fmt.Sprintf("%d of %d members up; losing one more leaves no majority to choose a primary", votersUp, voters)
		}
	case mongoSharded:
		c.FailoverReady, c.Failover = primaries > 0, "Every shard could choose a new primary"
		for _, p := range c.Nodes {
			if p.Role != "primary" {
				continue
			}
			known, knownUp := 0, 0
			for _, n := range c.Nodes {
				if n.ID == p.ID || n.Upstream == p.ID {
					known++
					if up(n) {
						knownUp++
					}
				}
			}
			if knownUp-1 <= known/2 {
				c.FailoverReady, c.Failover = false, "Too few known members around "+p.Name+" to choose a new primary"
				if known == 1 {
					c.Failover = p.Name + " has no replica"
				}
				break
			}
		}
	default:
		if primaries+replicas == 0 {
			return
		}
		c.FailoverReady = ready > 0
		c.Failover = fmt.Sprintf("%d of %d replicas could take over", ready, replicas)
		if replicas == 0 {
			c.Failover = "There is no replica"
		}
	}
}

func (m *Manager) Clusters() []Cluster {
	statuses := map[string]Status{}
	for _, st := range m.Statuses() {
		statuses[st.ID] = st
	}
	members := []member{}
	for _, in := range m.List() {
		if st, ok := statuses[in.ID]; ok && !in.Paused {
			members = append(members, member{in, st})
		}
	}
	return groupClusters(members)
}
