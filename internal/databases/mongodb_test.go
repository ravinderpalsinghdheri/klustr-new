package databases

import (
	"errors"
	"slices"
	"strings"
	"testing"
	"time"

	"go.mongodb.org/mongo-driver/v2/bson"
	"go.mongodb.org/mongo-driver/v2/mongo"
)

func rawDoc(t *testing.T, json string) bson.Raw {
	t.Helper()
	var d bson.D
	if err := bson.UnmarshalExtJSON([]byte(json), false, &d); err != nil {
		t.Fatal(err)
	}
	raw, err := bson.Marshal(d)
	if err != nil {
		t.Fatal(err)
	}
	return raw
}

func TestMongoCommandHidesValues(t *testing.T) {
	for in, want := range map[string]string{
		`{"find":"orders","filter":{"email":"secret","n":{"$gt":5}},"limit":3,"lsid":{"id":1},"$db":"shop"}`: `{ find: "orders", filter: { email: ?, n: { $gt: ? } }, limit: ? }`,
		`{"aggregate":"orders","pipeline":[{"$match":{"card":"secret"}},{"$limit":5}],"cursor":{}}`:          `{ aggregate: "orders", pipeline: [{ $match: { card: ? } }, { $limit: ? }] }`,
		`{"getMore":12,"collection":"orders"}`:                                                                              `{ getMore: ?, collection: "orders" }`,
		`{"insert":"orders","documents":[{"a":"secret"},{"a":"secret2"}]}`:                                                  `{ insert: "orders", documents: [{ a: ? }, …] }`,
		`{"find":"orders","filter":{"$or":[{"a":"secret"},{"b":["secret","x"]}]},"collection":"secret","comment":"secret"}`: `{ find: "orders", filter: { $or: [{ a: ? }, { b: [?, …] }] }, collection: ?, comment: ? }`,
	} {
		var d bson.D
		if err := bson.UnmarshalExtJSON([]byte(in), false, &d); err != nil {
			t.Fatal(err)
		}
		if got := mongoCommand(d); got != want {
			t.Errorf("got  %s\nwant %s", got, want)
		}
	}
}

func TestMongoLog(t *testing.T) {
	for _, c := range []struct{ line, severity, time, has string }{
		{`{"t":{"$date":"2026-12-27T01:02:03.456+05:30"},"s":"I","c":"COMMAND","id":51803,"ctx":"conn1","msg":"Slow query","attr":{"type":"command","ns":"shop.orders","command":{"find":"orders","filter":{"email":"secret"}},"planSummary":"COLLSCAN","durationMillis":120}}`,
			SeverityWarning, "2026-12-26T19:32:03.456Z", `Slow query, 120 ms  shop.orders  { find: "orders", filter: { email: ? } }  COLLSCAN`},
		{`{"t":{"$date":"2026-12-27T01:02:03.456Z"},"s":"E","c":"WRITE","id":1,"ctx":"conn1","msg":"Failed","attr":{"error":"E11000 dup key: { a: { b: \"secret\" } }","doc":{"x":"secret"},"code":11000}}`,
			SeverityError, "2026-12-27T01:02:03.456Z", "Failed error=E11000 dup key: ? code=11000"},
		{`2019-12-27T01:02:03.456+0000 I COMMAND  [conn1] command shop.orders command: find { filter: { email: "secret", n: 4111 } } 120ms`,
			SeverityInfo, "2019-12-27T01:02:03.456+0000", "command shop.orders"},
	} {
		l := parseLine(c.line, MongoDB)
		if l.Severity != c.severity || l.Time != c.time || !strings.Contains(l.Text, c.has) || strings.Contains(l.Text, "secret") || strings.Contains(l.Text, "4111") {
			t.Errorf("%+v", l)
		}
	}
}

func TestMongoStatus(t *testing.T) {
	st := blankStatus("")
	r := &reading{Status: &st, counters: map[string]float64{}}
	mongoStatus(r, rawDoc(t, `{"uptime":5,"connections":{"current":4,"available":96,"active":1},"opcounters":{"insert":1,"query":{"$numberLong":"2"},"update":3,"delete":4,"getmore":5,"command":6},
		"wiredTiger":{"cache":{"pages requested from the cache":100,"pages read into cache":10}},"opLatencies":{"reads":{"latency":5000,"ops":2}}}`))
	if st.Metrics["connections_max"] != 100 || st.Metrics["connections_idle"] != 3 || r.counters["queries"] != 21 || r.counters["cache_hits"] != 90 {
		t.Errorf("%v %v", st.Metrics, r.counters)
	}
	// Half of a sum is no figure.
	if _, ok := r.counters["query_ms"]; ok {
		t.Error("latency without the writes")
	}
}

func TestMongoReplication(t *testing.T) {
	at := time.Unix(1000, 0)
	read := func(role string, members ...mongoMember) *reading {
		st := blankStatus("")
		st.Replication.Role = role
		r := &reading{Status: &st, counters: map[string]float64{}}
		mongoReplication(r, members)
		return r
	}
	primary := mongoMember{Name: "a:1", Health: 1, State: "PRIMARY", Applied: at, Self: true}
	r := read("primary", primary,
		mongoMember{Name: "b:1", Health: 1, State: "SECONDARY", Applied: at.Add(-7 * time.Second), Source: "a:1"},
		mongoMember{Name: "c:1", Health: 0, State: "(not reachable/healthy)"},
		mongoMember{Name: "d:1", Health: 1, State: "ARBITER"})
	if r.Metrics["replication_lag_s"] != 7 || r.Metrics["nodes_down"] != 1 || r.Metrics["replication_broken"] != 0 {
		t.Error(r.Metrics)
	}
	if p := r.Replication.Peers; len(p) != 3 || p[0].Detail != "replica of a:1" || p[1].Healthy || p[1].LagSeconds != nil || p[2].Role != "arbiter" {
		t.Errorf("%+v", p)
	}
	r = read("replica", mongoMember{Name: "b:1", Health: 1, State: "SECONDARY", Applied: at, Self: true}, mongoMember{Name: "a:1", Health: 0, State: "(not reachable/healthy)"})
	if r.Metrics["replication_broken"] != 1 || !strings.Contains(r.Replication.Problem, "no primary") {
		t.Error(r.Metrics, r.Replication.Problem)
	}
	if _, ok := r.Metrics["replication_lag_s"]; ok {
		t.Error("a lag behind nothing")
	}
}

func TestMongoShards(t *testing.T) {
	peers, down, err := mongoShards(rawDoc(t, `{"replicaSets":{"cfg":{"hosts":[{"addr":"c:1","ok":true,"ismaster":true}]},"sa":{"hosts":[{"addr":"a:1","ok":true,"ismaster":true},{"addr":"b:1","ok":false,"ismaster":false}]}}}`), "cfg")
	if err != nil || down != 1 || len(peers) != 3 {
		t.Fatal(peers, down, err)
	}
	if peers[0].Detail != "shard sa" || peers[1].Detail != "replica of a:1" || peers[1].Healthy || peers[2].Detail != "config servers" {
		t.Errorf("%+v", peers)
	}
}

func TestMongoClusters(t *testing.T) {
	make := func(name, role, kind, key string, peers ...Peer) member {
		st := blankStatus(name)
		st.State, st.Health = StateOnline, HealthHealthy
		st.Replication = Replication{Kind: kind, Role: role, Key: key, Self: []string{name + ":27017"}, Peers: peers}
		return member{Instance{ID: name, Name: name, Engine: MongoDB, Host: "127.0.0.1", Port: 1000 + int(name[0])}, st}
	}
	peer := func(name, role, detail string, up bool) Peer {
		return Peer{Name: name + ":27017", Addr: name + ":27017", Role: role, Healthy: up, Detail: detail}
	}
	a := make("a", "primary", mongoSet, "k", peer("b", "replica", "replica of a:27017", true), peer("c", "arbiter", "", true))
	c := make("c", "arbiter", mongoSet, "", peer("a", "primary", "", true), peer("b", "replica", "", true))
	got := groupClusters([]member{a, c})
	if len(got) != 1 || len(got[0].Nodes) != 3 || !got[0].FailoverReady {
		t.Fatalf("%+v", got)
	}
	// Without the arbiter the one that is left is no majority.
	a.st.Replication.Peers[1].Healthy = false
	if got = groupClusters([]member{a}); got[0].FailoverReady || !strings.Contains(got[0].Failover, "no majority") {
		t.Errorf("%+v", got[0])
	}
	a.st.Replication.Peers = a.st.Replication.Peers[:1]
	router := make("r", "router", mongoSharded, "", peer("a", "primary", "shard sa", true), peer("b", "replica", "replica of a:27017", true), peer("z", "primary", "config servers", true))
	got = groupClusters([]member{a, router})
	if len(got) != 1 || got[0].Kind != mongoSharded || len(got[0].Nodes) != 4 || got[0].FailoverReady {
		t.Fatalf("%+v", got)
	}
	if i := slices.IndexFunc(got[0].Nodes, func(n ClusterNode) bool { return n.Role == "replica" }); got[0].Nodes[i].Upstream != "a" {
		t.Errorf("%+v", got[0].Nodes)
	}
}

func TestMongoProblem(t *testing.T) {
	refused := errors.New("connection refused")
	e := &mongoEngine{dialer: &mongoDialer{}}
	if classify(e.problem(mongo.CommandError{Code: 13, Message: "requires authentication"})) != StateAuth {
		t.Error("no account given")
	}
	e.in.User = "mon"
	if err := e.problem(mongo.CommandError{Code: 13}); classify(err) == StateAuth || mongoCode(err) != 13 {
		t.Error("a missing right is not a refused sign-in")
	}
	e.dialer.last = refused
	if err := e.problem(errors.New("server selection error")); err.Error() != refused.Error() || classify(err) != StateOffline {
		t.Error(err)
	}
}
