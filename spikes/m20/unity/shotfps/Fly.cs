// M20 写しの fps の試作：カメラを前へ進め、写すたびに初めて見る所を描かせる
using UnityEngine;

public class Fly : MonoBehaviour
{
    public float speed = 8;
    void Update() => transform.position += new Vector3(0, 0, speed * Time.deltaTime);
}
