package servers

import (
	"bytes"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"time"

	"golang.org/x/crypto/ssh"
)

const (
	CertValid       = "valid"
	CertExpired     = "expired"
	CertNotYetValid = "not-yet-valid"
	CertMismatch    = "mismatch"
	CertUnreadable  = "unreadable"
)

// CertificateInfo describes an SSH user certificate: a public key that a
// certificate authority signed for some accounts and some time. It has nothing
// to do with TLS.
type CertificateInfo struct {
	// Status is one of the Cert constants. Whether a server trusts the
	// authority is known only by signing in.
	Status  string `json:"status"`
	Problem string `json:"problem"`
	KeyID   string `json:"keyId"`
	Serial  string `json:"serial"`
	// Principals are the accounts it is for.
	Principals []string `json:"principals"`
	ValidFrom  string   `json:"validFrom"`
	// ValidTo is "" for a certificate that does not expire.
	ValidTo       string `json:"validTo"`
	CAType        string `json:"caType"`
	CAFingerprint string `json:"caFingerprint"`
}

func readCertificate(path string) (*ssh.Certificate, error) {
	info, err := os.Stat(path)
	if err != nil {
		return nil, err
	}
	if !info.Mode().IsRegular() || info.Size() > maxKeyFile {
		return nil, errors.New("this is not an SSH certificate file")
	}
	raw, err := os.ReadFile(path)
	if err != nil {
		return nil, err
	}
	if bytes.Contains(raw, []byte("-----BEGIN CERTIFICATE-----")) {
		return nil, errors.New("this is a TLS certificate; an SSH certificate is one line and usually ends in -cert.pub")
	}
	key, _, _, _, err := ssh.ParseAuthorizedKey(raw)
	if err != nil {
		return nil, errors.New("this is not an SSH certificate file")
	}
	cert, ok := key.(*ssh.Certificate)
	if !ok {
		return nil, errors.New("this is a plain public key, not a certificate; the file usually ends in -cert.pub")
	}
	if cert.CertType != ssh.UserCert {
		return nil, errors.New("this certificate is for a server, not for signing in as a user")
	}
	return cert, nil
}

func certTime(seconds uint64) time.Time {
	const max = 1<<63 - 1
	return time.Unix(int64(min(seconds, max)), 0)
}

// describeCertificate judges cert as of at, against the key it goes with.
func describeCertificate(cert *ssh.Certificate, key ssh.PublicKey, at time.Time) *CertificateInfo {
	info := &CertificateInfo{
		Status: CertValid, KeyID: cert.KeyId, Serial: strconv.FormatUint(cert.Serial, 10),
		Principals: append([]string{}, cert.ValidPrincipals...),
		CAType:     cert.SignatureKey.Type(), CAFingerprint: ssh.FingerprintSHA256(cert.SignatureKey),
	}
	if cert.ValidAfter != 0 {
		info.ValidFrom = stamp(certTime(cert.ValidAfter))
	}
	if cert.ValidBefore != ssh.CertTimeInfinity {
		info.ValidTo = stamp(certTime(cert.ValidBefore))
	}
	now := uint64(at.Unix())
	switch {
	case key != nil && !bytes.Equal(cert.Key.Marshal(), key.Marshal()):
		info.Status, info.Problem = CertMismatch, "the certificate was issued for another private key"
	case now < cert.ValidAfter:
		info.Status, info.Problem = CertNotYetValid, "the certificate is not valid before "+info.ValidFrom
	case cert.ValidBefore != ssh.CertTimeInfinity && now >= cert.ValidBefore:
		info.Status, info.Problem = CertExpired, "the certificate expired on "+info.ValidTo
	}
	return info
}

// certSigner signs in with the certificate at path and nothing else, so that
// a sign-in proves that the certificate works.
func certSigner(path string, signer ssh.Signer) (ssh.Signer, error) {
	cert, err := readCertificate(path)
	if err != nil {
		return nil, err
	}
	if info := describeCertificate(cert, signer.PublicKey(), time.Now()); info.Status != CertValid {
		return nil, errors.New(info.Problem)
	}
	return ssh.NewCertSigner(cert, signer)
}

// AddCertificate lists an SSH user certificate with its private key. Neither
// file is copied or changed. One that is no longer valid can be added: a
// renewed certificate usually takes the place of the old file.
func (m *Manager) AddCertificate(name, certPath, keyPath, passphrase string) error {
	saved, _, err := certificateAt(certPath, keyPath, passphrase)
	if err != nil {
		return err
	}
	if saved.Name = strings.TrimSpace(name); saved.Name == "" {
		saved.Name = filepath.Base(saved.CertPath)
	}
	return m.listKey(saved, ActivityImported)
}

func certificateAt(certPath, keyPath, passphrase string) (savedKey, *ssh.Certificate, error) {
	certPath, err := filePath(certPath, "choose a certificate file")
	if err != nil {
		return savedKey{}, nil, err
	}
	cert, err := readCertificate(certPath)
	if err != nil {
		return savedKey{}, nil, err
	}
	if keyPath, err = filePath(keyPath, "choose the private key the certificate was issued for"); err != nil {
		return savedKey{}, cert, err
	}
	public, encrypted, err := publicKeyOf(keyPath, passphrase)
	if err != nil {
		return savedKey{}, cert, err
	}
	if info := describeCertificate(cert, public, time.Now()); info.Status == CertMismatch {
		return savedKey{}, cert, errors.New(info.Problem)
	}
	return savedKey{Path: keyPath, CertPath: certPath, PublicKey: publicLine(public, ""), Encrypted: encrypted}, cert, nil
}

func (k savedKey) certificate(public ssh.PublicKey) *CertificateInfo {
	cert, err := readCertificate(k.CertPath)
	if err != nil {
		return &CertificateInfo{Status: CertUnreadable, Problem: fmt.Sprint(err), Principals: []string{}}
	}
	return describeCertificate(cert, public, time.Now())
}
