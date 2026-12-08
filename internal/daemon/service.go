package daemon

type ServiceOptions struct {
	ExecPath     string
	StateDir     string
	Host         string
	Port         int
	PortExplicit bool
}

type ServiceStatus struct {
	Supported  bool
	Platform   string
	Installed  bool
	Running    bool
	ConfigPath string
	Detail     string
}
