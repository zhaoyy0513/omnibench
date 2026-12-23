package services

import (
	"omnibench/internal/project"
)

// ProjectService exposes CRUD over local build projects (a path to a
// Dockerfile-based project, plus its build arguments).
type ProjectService struct {
	store *project.Store
}

func NewProjectService(store *project.Store) *ProjectService {
	return &ProjectService{store: store}
}

func (s *ProjectService) List() ([]project.Project, error) {
	return s.store.List()
}

func (s *ProjectService) Save(p project.Project) (project.Project, error) {
	return s.store.Save(p)
}

func (s *ProjectService) Delete(id string) error {
	return s.store.Delete(id)
}

// ScanLatestJar scans projectPath/jarDir (default "target") and returns the
// most recently built *.jar file name, for filling in a JAR_FILE build
// argument without the user having to type the version by hand. Works on
// the path typed into the form directly -- the project does not need to be
// saved first.
func (s *ProjectService) ScanLatestJar(projectPath, jarDir string) (string, error) {
	return project.ScanLatestJarIn(projectPath, jarDir)
}
