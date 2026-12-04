// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

/// @title MockSafe -- SOLO PARA TESTS
/// @notice Imita lo minimo de un Safe (Gnosis Safe) para probar el traspaso de la
/// administracion: expone getOwners()/getThreshold() como el Safe real (el script de traspaso
/// los lee para mostrar quien firma) y deja que un owner ejecute una llamada en nombre del
/// Safe. No implementa firmas multiples: en los tests basta con que la llamada salga desde la
/// direccion del Safe.
contract MockSafe {
    address[] private owners;
    uint256 private threshold;

    constructor(address[] memory _owners, uint256 _threshold) {
        require(_owners.length > 0 && _threshold > 0 && _threshold <= _owners.length, "config invalida");
        owners = _owners;
        threshold = _threshold;
    }

    function getOwners() external view returns (address[] memory) {
        return owners;
    }

    function getThreshold() external view returns (uint256) {
        return threshold;
    }

    function ejecutar(address destino, bytes calldata datos) external returns (bytes memory) {
        bool esOwner;
        for (uint256 i = 0; i < owners.length; i++) {
            if (owners[i] == msg.sender) esOwner = true;
        }
        require(esOwner, "solo un owner");
        (bool ok, bytes memory resultado) = destino.call(datos);
        if (!ok) {
            assembly {
                revert(add(resultado, 32), mload(resultado))
            }
        }
        return resultado;
    }
}
