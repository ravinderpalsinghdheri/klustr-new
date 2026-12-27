package app

import (
	"context"
	"fmt"
	"time"

	"klustr/internal/databases"
	"klustr/internal/kube"

	"github.com/wailsapp/wails/v3/pkg/application"
)

const (
	eventDatabaseStatus = "databases:status"
	eventDatabaseAlert  = "databases:alert"
)

// Databases is the service behind the Databases workspace. It is apart from
// App: it has connections, credentials and timers of its own, and only borrows
// the saved SSH servers and the kubeconfig contexts.
type Databases struct {
	ctx     context.Context
	manager *databases.Manager
	clients *kube.ClientManager
	problem string
}

func NewDatabases(a *App) *Databases {
	d := &Databases{clients: a.clients}
	d.manager = databases.NewManager(databases.Outside{
		Login:       a.servers.SavedLogin,
		DialService: a.clients.DialService,
		Workload: func(ctx context.Context, kubeContext, namespace, service string) (databases.Workload, error) {
			w, err := a.clients.DatabaseWorkload(ctx, kubeContext, namespace, service)
			out := databases.Workload{Pods: w.Pods, Ready: w.Ready, CPUPercent: w.CPUPercent, MemPercent: w.MemPercent, Problem: w.Problem}
			if c := w.Cluster; c != nil {
				out.Operator = &databases.OperatorCluster{
					Name: c.Name, Phase: c.Phase, Instances: c.Instances, Ready: c.Ready, Primary: c.Primary, Members: c.Members,
					LastBackup: c.LastBackup, LastFailedBackup: c.LastFailedBackup, FirstRecovery: c.FirstRecovery,
				}
			}
			return out, err
		},
		PodLogs: a.clients.DatabasePodLogs,
	}, databases.Events{
		Status: func(st databases.Status) { a.emit(eventDatabaseStatus, st) },
		Alert:  func(alert databases.Alert, quiet bool) { a.emit(eventDatabaseAlert, alert, quiet) },
	})
	return d
}

func (d *Databases) ServiceStartup(ctx context.Context, _ application.ServiceOptions) error {
	d.ctx = ctx
	// A list that cannot be read must not keep the rest from starting.
	if err := d.manager.Start(ctx); err != nil {
		d.problem = err.Error()
	}
	return nil
}

func (d *Databases) ServiceShutdown() error {
	d.manager.Shutdown()
	return nil
}

// DatabasesOverview is everything the workspace shows at once.
type DatabasesOverview struct {
	Instances []databases.Instance `json:"instances"`
	Statuses  []databases.Status   `json:"statuses"`
	Clusters  []databases.Cluster  `json:"clusters"`
	Alerts    []databases.Alert    `json:"alerts"`
	Rules     []databases.Rule     `json:"rules"`
	// Problem is why the list or the history is missing.
	Problem string `json:"problem"`
}

func (d *Databases) Overview() DatabasesOverview {
	problem := d.problem
	if problem == "" {
		problem = d.manager.HistoryProblem()
	}
	return DatabasesOverview{
		Instances: d.manager.List(), Statuses: d.manager.Statuses(), Clusters: d.manager.Clusters(),
		Alerts: d.manager.Alerts(), Rules: d.manager.Rules(), Problem: problem,
	}
}

func (d *Databases) Clusters() []databases.Cluster { return d.manager.Clusters() }

// SaveDatabase adds or changes a database. secret is its password: it goes to
// the system keyring, or stays in memory where there is none. Without setSecret
// the one it has stays.
func (d *Databases) SaveDatabase(in databases.Instance, secret string, setSecret bool) (databases.Instance, error) {
	if d.problem != "" {
		// Saving would replace the list that could not be read.
		return in, fmt.Errorf("the database list cannot be changed: %s", d.problem)
	}
	return d.manager.Save(in, given(secret, setSecret))
}

func given(secret string, set bool) *string {
	if !set {
		return nil
	}
	return &secret
}

func (d *Databases) RemoveDatabase(id string) error { return d.manager.Remove(id) }

func (d *Databases) TestDatabase(in databases.Instance, secret string, setSecret bool) (databases.TestResult, error) {
	return d.manager.Test(d.ctx, in, given(secret, setSecret))
}

func (d *Databases) RefreshDatabase(id string) error { return d.manager.Refresh(id) }

// DatabaseSection reads the tables of a detail tab: queries, connections,
// replication, storage, configuration or backups.
func (d *Databases) DatabaseSection(id, name string) ([]databases.Table, error) {
	return d.manager.Section(d.ctx, id, name)
}

func (d *Databases) DatabaseLogs(id, kind string, lines int) (databases.Log, error) {
	return d.manager.Logs(d.ctx, id, kind, lines)
}

// DatabaseHistory returns the kept figures between two times in RFC 3339.
func (d *Databases) DatabaseHistory(ids, metrics []string, from, to string) ([]databases.Series, error) {
	start, end, err := period(from, to)
	if err != nil {
		return nil, err
	}
	return d.manager.History(ids, metrics, start, end)
}

func (d *Databases) DatabaseReport(ids []string, from, to string) ([]databases.ReportRow, error) {
	start, end, err := period(from, to)
	if err != nil {
		return nil, err
	}
	return d.manager.Report(ids, start, end)
}

func period(from, to string) (start, end time.Time, err error) {
	if start, err = time.Parse(time.RFC3339, from); err != nil {
		return start, end, err
	}
	end, err = time.Parse(time.RFC3339, to)
	return start, end, err
}

func (d *Databases) AcknowledgeDatabaseAlert(id string) error { return d.manager.AcknowledgeAlert(id) }
func (d *Databases) ResolveDatabaseAlert(id string) error     { return d.manager.ResolveAlert(id) }
func (d *Databases) MuteDatabaseAlert(id string, minutes int) error {
	return d.manager.MuteAlert(id, minutes)
}

func (d *Databases) SaveDatabaseRule(rule databases.Rule) error { return d.manager.SaveRule(rule) }

// RemoveDatabaseRule deletes a rule, or puts a built-in one back to its defaults.
func (d *Databases) RemoveDatabaseRule(id string) error { return d.manager.RemoveRule(id) }

// FindDatabaseServices lists what looks like a database in a Kubernetes cluster.
func (d *Databases) FindDatabaseServices(contextName string) ([]kube.DatabaseService, error) {
	ctx, cancel := context.WithTimeout(d.ctx, 20*time.Second)
	defer cancel()
	return d.clients.DatabaseServices(ctx, contextName)
}
