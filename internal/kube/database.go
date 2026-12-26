package kube

import (
	"cmp"
	"context"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"os"
	"slices"
	"strconv"
	"strings"
	"sync"
	"time"

	corev1 "k8s.io/api/core/v1"
	apierrors "k8s.io/apimachinery/pkg/api/errors"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/apis/meta/v1/unstructured"
	"k8s.io/apimachinery/pkg/labels"
	"k8s.io/apimachinery/pkg/runtime/schema"
	"k8s.io/client-go/kubernetes"
	"k8s.io/client-go/rest"
	"k8s.io/client-go/tools/portforward"
	"k8s.io/streaming/pkg/httpstream"
)

// The calls in this file serve the Databases workspace. They ask the API server
// directly, so they need neither an open cluster nor a watch.

const cnpgClusterLabel = "cnpg.io/cluster"

var cnpgClusters = schema.GroupVersionResource{Group: "postgresql.cnpg.io", Version: "v1", Resource: "clusters"}

// DatabaseService is a Service that looks like one of a database.
type DatabaseService struct {
	Namespace string `json:"namespace"`
	Name      string `json:"name"`
	Port      int32  `json:"port"`
	Engine    string `json:"engine"`
	Ready     int    `json:"ready"`
	// Operator is "CloudNativePG" for a cluster it runs.
	Operator string `json:"operator"`
}

// DatabaseWorkload is what Kubernetes knows about the Pods behind a Service.
// CPUPercent and MemPercent are of the limits, and -1 without them.
type DatabaseWorkload struct {
	Pods, Ready            int
	CPUPercent, MemPercent float64
	Problem                string
	Cluster                *CNPGCluster
}

type CNPGCluster struct {
	Name, Phase, Primary                        string
	Instances, Ready                            int
	Members                                     []string
	LastBackup, LastFailedBackup, FirstRecovery string
}

func databaseEngine(port int32, images string) string {
	for _, e := range []struct {
		engine string
		words  []string
		port   int32
	}{
		{"clickhouse", []string{"clickhouse"}, 8123},
		{"mariadb", []string{"mariadb"}, 3306},
		{"mysql", []string{"mysql", "percona"}, 3306},
		{"redis", []string{"redis", "valkey"}, 6379},
		{"mongodb", []string{"mongo"}, 27017},
		{"postgresql", []string{"postgres", "timescale", "spilo", "cloudnative-pg"}, 5432},
	} {
		for _, word := range e.words {
			if strings.Contains(images, word) && port == e.port {
				return e.engine
			}
		}
	}
	return map[int32]string{5432: "postgresql", 3306: "mysql", 6379: "redis", 8123: "clickhouse", 27017: "mongodb"}[port]
}

// DatabaseServices lists the Services of a cluster that look like databases.
func (m *ClientManager) DatabaseServices(ctx context.Context, contextName string) ([]DatabaseService, error) {
	cs, err := m.Clientset(contextName)
	if err != nil {
		return nil, err
	}
	services, err := cs.CoreV1().Services("").List(ctx, metav1.ListOptions{})
	if err != nil {
		return nil, err
	}
	pods, err := cs.CoreV1().Pods("").List(ctx, metav1.ListOptions{})
	if err != nil {
		return nil, err
	}
	out := []DatabaseService{}
	for i := range services.Items {
		svc := &services.Items[i]
		if len(svc.Spec.Selector) == 0 {
			continue
		}
		selector := labels.SelectorFromSet(svc.Spec.Selector)
		images, ready, operator := "", 0, ""
		for j := range pods.Items {
			pod := &pods.Items[j]
			if pod.Namespace != svc.Namespace || !selector.Matches(labels.Set(pod.Labels)) {
				continue
			}
			for _, c := range pod.Spec.Containers {
				images += " " + strings.ToLower(c.Image)
			}
			if pod.DeletionTimestamp == nil && podReady(pod) {
				ready++
			}
			if pod.Labels[cnpgClusterLabel] != "" {
				operator = "CloudNativePG"
			}
		}
		// Of any instance, which may be another one each time.
		if operator != "" && strings.HasSuffix(svc.Name, "-r") {
			continue
		}
		for _, port := range svc.Spec.Ports {
			if engine := databaseEngine(port.Port, images); engine != "" && port.Protocol != corev1.ProtocolUDP {
				out = append(out, DatabaseService{Namespace: svc.Namespace, Name: svc.Name, Port: port.Port, Engine: engine, Ready: ready, Operator: operator})
			}
		}
	}
	slices.SortFunc(out, func(a, b DatabaseService) int {
		return cmp.Or(cmp.Compare(a.Namespace, b.Namespace), cmp.Compare(a.Name, b.Name), cmp.Compare(a.Port, b.Port))
	})
	return out, nil
}

func servicePods(ctx context.Context, cs kubernetes.Interface, namespace, name string) (*corev1.Service, []*corev1.Pod, error) {
	svc, err := cs.CoreV1().Services(namespace).Get(ctx, name, metav1.GetOptions{})
	if err != nil {
		return nil, nil, err
	}
	if len(svc.Spec.Selector) == 0 {
		return nil, nil, errors.New("the Service selects no Pods")
	}
	list, err := cs.CoreV1().Pods(namespace).List(ctx, metav1.ListOptions{LabelSelector: labels.SelectorFromSet(svc.Spec.Selector).String()})
	if err != nil {
		return nil, nil, err
	}
	pods := make([]*corev1.Pod, len(list.Items))
	for i := range list.Items {
		pods[i] = &list.Items[i]
	}
	return svc, pods, nil
}

// DialService opens a connection to a ready Pod of a Service through the API
// server, without a listening port on this computer.
func (m *ClientManager) DialService(ctx context.Context, contextName, namespace, name string, port int) (net.Conn, error) {
	cs, err := m.Clientset(contextName)
	if err != nil {
		return nil, err
	}
	cfg, err := m.restConfig(contextName)
	if err != nil {
		return nil, err
	}
	svc, pods, err := servicePods(ctx, cs, namespace, name)
	if err != nil {
		return nil, err
	}
	ports, err := resolveForwardPorts(svc, pods)
	if err != nil {
		return nil, err
	}
	i := slices.IndexFunc(ports, func(p forwardPort) bool { return int(p.Port) == port })
	if i < 0 {
		return nil, fmt.Errorf("the Service %s has no TCP port %d", name, port)
	}
	if len(ports[i].targets) == 0 {
		return nil, fmt.Errorf("the Service %s has no ready Pod", name)
	}
	target := ports[i].targets[0]
	// The connection outlives ctx, which is only for opening it.
	life, end := context.WithCancel(context.WithoutCancel(ctx))
	stop := context.AfterFunc(ctx, end)
	conn, err := dialPod(life, cs, cfg, namespace, target)
	if err == nil && !stop() {
		_ = conn.Close()
		err = ctx.Err()
	}
	if err != nil {
		end()
		return nil, err
	}
	conn.end = end
	return conn, nil
}

func dialPod(ctx context.Context, cs *kubernetes.Clientset, cfg *rest.Config, namespace string, target forwardTarget) (*podConn, error) {
	dialer, err := newPortForwardDialer(ctx, cs, cfg, namespace, target.name)
	if err != nil {
		return nil, err
	}
	conn, _, err := dialer.Dial(portforward.PortForwardProtocolV1Name)
	if err != nil {
		return nil, err
	}
	headers := http.Header{}
	headers.Set(corev1.PortHeader, strconv.Itoa(int(target.port)))
	headers.Set(corev1.PortForwardRequestIDHeader, "0")
	headers.Set(corev1.StreamType, corev1.StreamTypeError)
	problems, err := conn.CreateStream(headers)
	if err != nil {
		_ = conn.Close()
		return nil, err
	}
	_ = problems.Close() // Nothing is written to it.
	headers.Set(corev1.StreamType, corev1.StreamTypeData)
	data, err := conn.CreateStream(headers)
	if err != nil {
		_ = conn.Close()
		return nil, err
	}
	c := &podConn{data: data, conn: conn, in: make(chan []byte), closed: make(chan struct{})}
	go c.receive()
	go func() {
		// What the kubelet says here is why the connection failed.
		if text, _ := io.ReadAll(io.LimitReader(problems, 4096)); len(text) > 0 {
			c.fail(fmt.Errorf("the Pod %s did not accept the connection: %s", target.name, strings.TrimSpace(string(text))))
		}
	}()
	return c, nil
}

// podConn is a net.Conn over a port-forward stream. The streams know no
// deadlines, which the database drivers rely on.
type podConn struct {
	data httpstream.Stream
	conn httpstream.Connection
	end  context.CancelFunc

	in   chan []byte
	rest []byte

	mu       sync.Mutex
	deadline time.Time
	changed  chan struct{} // Closed when the deadline moves.
	err      error
	once     sync.Once
	closed   chan struct{}
}

func (c *podConn) fail(err error) {
	c.once.Do(func() {
		c.mu.Lock()
		c.err = err
		c.mu.Unlock()
		close(c.closed)
		go func() {
			_ = c.data.Reset()
			_ = c.conn.Close()
			if c.end != nil {
				c.end()
			}
		}()
	})
}

func (c *podConn) receive() {
	for {
		buf := make([]byte, 32<<10)
		n, err := c.data.Read(buf)
		if n > 0 {
			select {
			case c.in <- buf[:n]:
			case <-c.closed:
				return
			}
		}
		if err != nil {
			c.fail(err)
			return
		}
	}
}

func (c *podConn) problem() error {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.err
}

func (c *podConn) Read(p []byte) (int, error) {
	if len(c.rest) == 0 {
		for {
			c.mu.Lock()
			deadline := c.deadline
			if c.changed == nil {
				c.changed = make(chan struct{})
			}
			changed := c.changed
			c.mu.Unlock()
			var expired <-chan time.Time
			var timer *time.Timer
			if !deadline.IsZero() {
				timer = time.NewTimer(time.Until(deadline))
				expired = timer.C
			}
			var got, again bool
			select {
			case c.rest = <-c.in:
				got = true
			case <-changed:
				again = true
			case <-expired:
			case <-c.closed:
			}
			if timer != nil {
				timer.Stop()
			}
			if got {
				break
			}
			if again {
				continue
			}
			if err := c.problem(); err != nil {
				return 0, err
			}
			return 0, os.ErrDeadlineExceeded
		}
	}
	n := copy(p, c.rest)
	c.rest = c.rest[n:]
	return n, nil
}

func (c *podConn) Write(p []byte) (int, error) {
	if err := c.problem(); err != nil {
		return 0, err
	}
	return c.data.Write(p)
}

func (c *podConn) Close() error {
	c.fail(net.ErrClosed)
	return nil
}

func (c *podConn) SetReadDeadline(t time.Time) error {
	c.mu.Lock()
	defer c.mu.Unlock()
	c.deadline = t
	if c.changed != nil {
		close(c.changed)
		c.changed = nil
	}
	return nil
}

func (c *podConn) SetDeadline(t time.Time) error    { return c.SetReadDeadline(t) }
func (c *podConn) SetWriteDeadline(time.Time) error { return nil }
func (c *podConn) LocalAddr() net.Addr              { return podAddr{} }
func (c *podConn) RemoteAddr() net.Addr             { return podAddr{} }

type podAddr struct{}

func (podAddr) Network() string { return "tcp" }
func (podAddr) String() string  { return "pod" }

// DatabaseWorkload reads the state of the Pods behind a Service, and of the
// CloudNativePG cluster they belong to.
func (m *ClientManager) DatabaseWorkload(ctx context.Context, contextName, namespace, name string) (DatabaseWorkload, error) {
	out := DatabaseWorkload{CPUPercent: -1, MemPercent: -1}
	cs, err := m.Clientset(contextName)
	if err != nil {
		return out, err
	}
	_, pods, err := servicePods(ctx, cs, namespace, name)
	if err != nil {
		return out, err
	}
	out.Pods = len(pods)
	var cpuLimit, memLimit int64
	names, cluster := map[string]bool{}, ""
	for _, pod := range pods {
		names[pod.Name] = true
		cluster = cmp.Or(cluster, pod.Labels[cnpgClusterLabel])
		if pod.DeletionTimestamp == nil && podReady(pod) {
			out.Ready++
		}
		for _, c := range pod.Spec.Containers {
			cpuLimit += c.Resources.Limits.Cpu().MilliValue()
			memLimit += c.Resources.Limits.Memory().Value()
		}
	}
	metrics, err := m.ListPodMetrics(ctx, contextName, namespace)
	if err != nil || metrics == nil {
		out.Problem = "The cluster has no metrics API, so CPU and RAM stay unknown."
	} else {
		var cpu, mem int64
		found := false
		for _, p := range metrics {
			if names[p.Name] {
				cpu, mem, found = cpu+p.CPUMC, mem+p.MemB, true
			}
		}
		if found && cpuLimit > 0 {
			out.CPUPercent = float64(cpu) / float64(cpuLimit) * 100
		}
		if found && memLimit > 0 {
			out.MemPercent = float64(mem) / float64(memLimit) * 100
		}
		if cpuLimit == 0 || memLimit == 0 {
			out.Problem = "The Pods have no CPU or memory limit to measure against."
		}
	}
	if cluster != "" {
		if out.Cluster, err = m.cnpgCluster(ctx, contextName, namespace, cluster); err != nil {
			out.Problem = strings.TrimSpace(out.Problem + " CloudNativePG: " + err.Error())
		}
	}
	return out, nil
}

func (m *ClientManager) cnpgCluster(ctx context.Context, contextName, namespace, name string) (*CNPGCluster, error) {
	dyn, err := m.dynamicClient(contextName)
	if err != nil {
		return nil, err
	}
	obj, err := dyn.Resource(cnpgClusters).Namespace(namespace).Get(ctx, name, metav1.GetOptions{})
	if err != nil {
		if apierrors.IsForbidden(err) {
			return nil, errors.New("no permission to read clusters.postgresql.cnpg.io")
		}
		return nil, err
	}
	return cnpgFrom(obj), nil
}

func cnpgFrom(obj *unstructured.Unstructured) *CNPGCluster {
	text := func(field string) string {
		v, _, _ := unstructured.NestedString(obj.Object, "status", field)
		return v
	}
	number := func(field string) int {
		v, _, _ := unstructured.NestedInt64(obj.Object, "status", field)
		return int(v)
	}
	members, _, _ := unstructured.NestedStringSlice(obj.Object, "status", "instanceNames")
	return &CNPGCluster{
		Name: obj.GetName(), Phase: text("phase"), Primary: text("currentPrimary"), Instances: number("instances"), Ready: number("readyInstances"), Members: members,
		LastBackup: text("lastSuccessfulBackup"), LastFailedBackup: text("lastFailedBackup"), FirstRecovery: text("firstRecoverabilityPoint"),
	}
}

// DatabasePodLogs returns the last lines of the first Pod behind a Service. It
// takes a ready one if there is one.
func (m *ClientManager) DatabasePodLogs(ctx context.Context, contextName, namespace, name string, lines int) (string, error) {
	cs, err := m.Clientset(contextName)
	if err != nil {
		return "", err
	}
	_, pods, err := servicePods(ctx, cs, namespace, name)
	if err != nil {
		return "", err
	}
	if len(pods) == 0 {
		return "", errors.New("the Service has no Pods")
	}
	pod := pods[max(0, slices.IndexFunc(pods, podReady))]
	tail, most := int64(lines), int64(4<<20)
	raw, err := cs.CoreV1().Pods(namespace).GetLogs(pod.Name, &corev1.PodLogOptions{Container: pod.Spec.Containers[0].Name, TailLines: &tail, LimitBytes: &most}).DoRaw(ctx)
	return string(raw), err
}
